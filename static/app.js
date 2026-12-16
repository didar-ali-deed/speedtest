(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const DURATION_MS = 8000;
  const STREAMS = 4;
  const UPLOAD_WORKERS = 3;
  const HISTORY_KEY = "speedtest.history.v1";
  const HISTORY_LIMIT = 5;
  const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 112;
  const stages = ["latency", "download", "upload"];

  const mbps = (bytes, milliseconds) =>
    (bytes * 8) / 1e6 / (milliseconds / 1000);

  function setGauge(value, unit, maxValue = 1000) {
    const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
    const ratio = Math.min(1, safeValue / maxValue);
    $("gauge-value").textContent = safeValue.toFixed(1);
    $("gauge-unit").textContent = unit;
    $("gauge-progress").style.strokeDasharray = String(GAUGE_CIRCUMFERENCE);
    $("gauge-progress").style.strokeDashoffset =
      String(GAUGE_CIRCUMFERENCE * (1 - ratio));
  }

  function setStatus(message, state = "working") {
    $("status").textContent = message;
    $("status").dataset.state = state;
  }

  function setStage(activeStage) {
    const activeIndex = stages.indexOf(activeStage);
    document.querySelectorAll("[data-stage]").forEach((element) => {
      const index = stages.indexOf(element.dataset.stage);
      element.classList.toggle("is-active", index === activeIndex);
      element.classList.toggle("is-done", activeIndex >= 0 && index < activeIndex);
    });
  }

  function readHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.slice(0, HISTORY_LIMIT) : [];
    } catch {
      return [];
    }
  }

  function renderHistory() {
    const list = $("history-list");
    const history = readHistory();
    list.replaceChildren();

    if (history.length === 0) {
      const empty = document.createElement("li");
      empty.className = "history-empty";
      empty.textContent = "Your completed tests will appear here.";
      list.append(empty);
      return;
    }

    history.forEach((item) => {
      const entry = document.createElement("li");
      entry.className = "history-entry";

      const details = document.createElement("div");
      details.className = "history-entry-details";

      const date = document.createElement("span");
      date.className = "history-date";
      date.textContent = new Date(item.timestamp).toLocaleString();

      const summary = document.createElement("span");
      summary.className = "history-summary";
      summary.textContent =
        `↓ ${item.download.toFixed(1)} Mbps  ↑ ${item.upload.toFixed(1)} Mbps`;

      const latency = document.createElement("span");
      latency.className = "history-latency";
      latency.textContent =
        `Ping ${item.ping.toFixed(1)} ms · Jitter ${item.jitter.toFixed(1)} ms`;

      details.append(date, summary, latency);
      entry.append(details);
      list.append(entry);
    });
  }

  function saveHistory(result) {
    const history = readHistory();
    history.unshift({ ...result, timestamp: new Date().toISOString() });
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, HISTORY_LIMIT)));
    } catch {
      setStatus("Test complete · history could not be saved in this browser", "success");
    }
    renderHistory();
  }

  async function testPing(sampleCount = 10) {
    if (!Number.isInteger(sampleCount) || sampleCount < 2) {
      throw new Error("Latency test requires at least two samples");
    }

    const warmup = await fetch("/ping", { cache: "no-store" });
    if (!warmup.ok) {
      throw new Error(`Latency warm-up failed (HTTP ${warmup.status})`);
    }

    const samples = [];
    for (let index = 0; index < sampleCount; index += 1) {
      const startedAt = performance.now();
      const response = await fetch(`/ping?r=${Math.random()}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`Latency request failed (HTTP ${response.status})`);
      }
      samples.push(performance.now() - startedAt);
    }

    const jitter =
      samples.slice(1).reduce(
        (sum, value, index) => sum + Math.abs(value - samples[index]),
        0,
      ) /
      (samples.length - 1);

    const sorted = [...samples].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2;

    return { median, jitter };
  }

  async function testDownload() {
    const controller = new AbortController();
    let totalBytes = 0;
    const startedAt = performance.now();

    const updateDownloadGauge = () => {
      const elapsed = Math.max(1, performance.now() - startedAt);
      setGauge(mbps(totalBytes, elapsed), "Mbps");
    };

    const worker = async () => {
      try {
        while (!controller.signal.aborted) {
          const response = await fetch(
            `/download?mb=100&r=${Math.random()}`,
            { cache: "no-store", signal: controller.signal },
          );

          if (!response.ok) {
            throw new Error(`Download failed (HTTP ${response.status})`);
          }
          if (!response.body) {
            throw new Error("Streaming responses are unavailable in this browser");
          }

          const reader = response.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              totalBytes += value.byteLength;
              updateDownloadGauge();
            }
          } finally {
            reader.releaseLock();
          }
        }
      } catch (error) {
        if (error.name !== "AbortError") {
          controller.abort();
          throw error;
        }
      }
    };

    const timer = setTimeout(() => controller.abort(), DURATION_MS);
    try {
      await Promise.all(
        Array.from({ length: STREAMS }, () => worker()),
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
    }

    const elapsed = Math.min(DURATION_MS, performance.now() - startedAt);
    if (totalBytes === 0) throw new Error("No download data was received");
    return mbps(totalBytes, Math.max(1, elapsed));
  }

  async function testUpload() {
    const randomPayload = crypto.getRandomValues(new Uint8Array(65536));
    const body = new Blob(
      Array.from({ length: 128 }, () => new Blob([randomPayload])),
    ); // 8 MiB per request

    let acknowledgedBytes = 0;
    let inFlightBytes = 0;
    let stopped = false;
    const requests = new Set();
    const startedAt = performance.now();

    const updateUploadGauge = () => {
      const elapsed = Math.max(1, performance.now() - startedAt);
      setGauge(mbps(acknowledgedBytes + inFlightBytes, elapsed), "Mbps");
    };

    const sendUpload = () =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        let settled = false;
        let lastLoaded = 0;
        requests.add(xhr);

        const finish = (error, confirmedBytes = 0) => {
          if (settled) return;
          settled = true;
          requests.delete(xhr);
          inFlightBytes = Math.max(0, inFlightBytes - lastLoaded);

          if (error) {
            updateUploadGauge();
            reject(error);
            return;
          }

          acknowledgedBytes += confirmedBytes;
          updateUploadGauge();
          resolve();
        };

        xhr.upload.onprogress = (event) => {
          const loaded = Math.min(event.loaded, body.size);
          inFlightBytes += Math.max(0, loaded - lastLoaded);
          lastLoaded = loaded;
          updateUploadGauge();
        };

        xhr.onload = () => {
          if (xhr.status < 200 || xhr.status >= 300) {
            finish(new Error(`Upload failed (HTTP ${xhr.status})`));
            return;
          }

          try {
            const result = JSON.parse(xhr.responseText);
            if (
              !Number.isSafeInteger(result.received) ||
              result.received < 0 ||
              result.received > body.size
            ) {
              throw new Error("Server returned an invalid upload byte count");
            }
            finish(null, result.received);
          } catch (error) {
            finish(error);
          }
        };

        xhr.onerror = () => finish(new Error("Upload network error"));
        xhr.onabort = () =>
          finish(
            stopped ? null : new Error("Upload was cancelled unexpectedly"),
          );

        xhr.open("POST", "/upload");
        xhr.send(body);
      });

    const worker = async () => {
      while (!stopped) {
        await sendUpload();
      }
    };

    const timer = setTimeout(() => {
      stopped = true;
      requests.forEach((xhr) => xhr.abort());
    }, DURATION_MS);

    try {
      await Promise.all(
        Array.from({ length: UPLOAD_WORKERS }, () => worker()),
      );
    } catch (error) {
      stopped = true;
      requests.forEach((xhr) => xhr.abort());
      throw error;
    } finally {
      clearTimeout(timer);
      stopped = true;
      requests.forEach((xhr) => xhr.abort());
    }

    const elapsed = Math.min(DURATION_MS, performance.now() - startedAt);
    if (acknowledgedBytes === 0) {
      throw new Error("The server did not confirm any uploaded data");
    }
    return mbps(acknowledgedBytes, Math.max(1, elapsed));
  }

  async function runTest() {
    const startButton = $("start");
    startButton.disabled = true;
    startButton.textContent = "Testing…";
    ["ping", "down", "up", "jitter"].forEach((id) => {
      $(id).textContent = "—";
    });
    setStage("latency");
    setStatus("Measuring latency", "working");
    setGauge(0, "ms", 100);

    try {
      const { median, jitter } = await testPing();
      $("ping").textContent = median.toFixed(1);
      $("jitter").textContent = jitter.toFixed(1);
      setGauge(median, "ms", 100);
      setStage("download");
      setStatus("Measuring download speed", "working");

      const download = await testDownload();
      $("down").textContent = download.toFixed(1);
      setStage("upload");
      setStatus("Measuring upload speed", "working");

      const upload = await testUpload();
      $("up").textContent = upload.toFixed(1);

      const result = { ping: median, jitter, download, upload };
      setGauge(download, "Mbps");
      setStage("complete");
      setStatus("Test completed successfully", "success");
      saveHistory(result);
    } catch (error) {
      setStage("");
      setStatus(`Test failed · ${error.message}`, "error");
    } finally {
      startButton.disabled = false;
      startButton.textContent = "Run test again";
    }
  }

  $("start").addEventListener("click", runTest);
  renderHistory();
})();
