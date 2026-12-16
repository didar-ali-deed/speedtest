(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const DURATION_MS = 8000;
  const STREAMS = 4;
  const UPLOAD_WORKERS = 3;
  const HISTORY_KEY = "speedtest.history.v1";
  const HISTORY_LIMIT = 10;
  const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 112;
  const stages = ["latency", "download", "upload"];
  let latestResult = null;
  let testConfig = null;

  const mbps = (bytes, milliseconds) =>
    (bytes * 8) / 1e6 / (milliseconds / 1000);

  async function loadTestConfig() {
    if (testConfig) return testConfig;

    const response = await fetch("/config", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(\`Could not load test configuration (HTTP \${response.status})\`);
    }

    const config = await response.json();
    const downloadMb = Number(config.default_download_mb);
    const maxUploadBytes = Number(config.max_upload_bytes);

    if (
      !Number.isInteger(downloadMb) ||
      downloadMb < 1 ||
      downloadMb > 200 ||
      !Number.isInteger(maxUploadBytes) ||
      maxUploadBytes < 1024 ||
      maxUploadBytes > 64 * 1024 * 1024
    ) {
      throw new Error("Server returned invalid test limits");
    }

    testConfig = {
      downloadMb,
      uploadBytes: Math.min(8 * 1024 * 1024, maxUploadBytes),
    };
    return testConfig;
  }

  function createUploadBody(maxUploadBytes) {
    const targetBytes = Math.min(8 * 1024 * 1024, maxUploadBytes);
    const chunkSize = Math.min(65536, targetBytes);
    const randomChunk = crypto.getRandomValues(new Uint8Array(chunkSize));
    const parts = [];
    let remaining = targetBytes;

    while (remaining > 0) {
      const length = Math.min(chunkSize, remaining);
      parts.push(length === chunkSize ? randomChunk : randomChunk.slice(0, length));
      remaining -= length;
    }

    return new Blob(parts);
  }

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
      element.classList.toggle(
        "is-done",
        activeStage === "complete" || (activeIndex >= 0 && index < activeIndex),
      );
    });
  }

  function readHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (item) =>
            item &&
            Number.isFinite(item.download) &&
            Number.isFinite(item.upload) &&
            Number.isFinite(item.ping) &&
            Number.isFinite(item.jitter) &&
            Number.isFinite(Date.parse(item.timestamp)),
        )
        .slice(0, HISTORY_LIMIT);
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
        `HTTP latency ${item.ping.toFixed(1)} ms · jitter ${item.jitter.toFixed(1)} ms · ${Number.isFinite(item.failureRate) ? item.failureRate.toFixed(1) + "% failed" : "probe failures not recorded"}`;

      details.append(date, summary, latency);
      entry.append(details);
      list.append(entry);
    });
  }

  function saveHistory(result) {
    const history = readHistory();
    history.unshift({
      ...result,
      timestamp: result.timestamp || new Date().toISOString(),
    });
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
    let failedProbes = 0;

    for (let index = 0; index < sampleCount; index += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const startedAt = performance.now();

      try {
        const response = await fetch(`/ping?r=${Math.random()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          failedProbes += 1;
          continue;
        }
        samples.push(performance.now() - startedAt);
      } catch {
        failedProbes += 1;
      } finally {
        clearTimeout(timeout);
      }
    }

    if (samples.length < 2) {
      throw new Error(`Only ${samples.length} latency probes succeeded`);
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

    return {
      median,
      jitter,
      failureRate: (failedProbes / sampleCount) * 100,
    };
  }

  async function testDownload(downloadMb) {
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
            `/download?mb=${downloadMb}&r=${Math.random()}`,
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

  async function testUpload(maxUploadBytes) {
    const body = createUploadBody(maxUploadBytes);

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
    $("share-result").hidden = true;
    latestResult = null;
    ["ping", "down", "up", "jitter", "probes"].forEach((id) => {
      $(id).textContent = "—";
    });
    setStage("latency");
    setStatus("Preparing test", "working");
    setGauge(0, "ms", 100);

    try {
      const config = await loadTestConfig();
      setStatus("Measuring HTTP latency", "working");
      const { median, jitter, failureRate } = await testPing();
      $("ping").textContent = median.toFixed(1);
      $("jitter").textContent = jitter.toFixed(1);
      $("probes").textContent = failureRate.toFixed(1);
      setGauge(median, "ms", 100);
      setStage("download");
      setStatus("Measuring download speed", "working");

      const download = await testDownload(config.downloadMb);
      $("down").textContent = download.toFixed(1);
      setStage("upload");
      setStatus("Measuring upload speed", "working");

      const upload = await testUpload(config.uploadBytes);
      $("up").textContent = upload.toFixed(1);

      const result = {
        ping: median,
        jitter,
        failureRate,
        download,
        upload,
        timestamp: new Date().toISOString(),
      };
      latestResult = result;
      $("share-result").hidden = false;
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

  function resultText(result) {
    return [
      "SpeedTest results",
      `Download: ${result.download.toFixed(1)} Mbps`,
      `Upload: ${result.upload.toFixed(1)} Mbps`,
      `HTTP latency: ${result.ping.toFixed(1)} ms`,
      `HTTP jitter estimate: ${result.jitter.toFixed(1)} ms`,
      `Failed HTTP probes: ${result.failureRate.toFixed(1)}%`,
      `Tested: ${new Date(result.timestamp).toLocaleString()}`,
    ].join("\n");
  }

  $("share-result").addEventListener("click", async () => {
    if (!latestResult) return;
    const text = resultText(latestResult);

    try {
      if (navigator.share) {
        await navigator.share({ title: "SpeedTest results", text });
        setStatus("Results shared", "success");
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setStatus("Results copied to clipboard", "success");
      } else {
        throw new Error("Sharing is not supported by this browser");
      }
    } catch (error) {
      if (error.name !== "AbortError") {
        setStatus(error.message, "error");
      }
    }
  });

  $("export-history").addEventListener("click", () => {
    const history = readHistory();
    if (history.length === 0) {
      setStatus("There are no saved tests to export", "error");
      return;
    }

    const columns = [
      "timestamp",
      "download_mbps",
      "upload_mbps",
      "http_latency_ms",
      "http_jitter_estimate_ms",
      "failed_http_probes_percent",
    ];
    const escapeCell = (value) =>
      `"${String(value ?? "").replace(/"/g, '""')}"`;
    const rows = history.map((item) => [
      item.timestamp,
      item.download,
      item.upload,
      item.ping,
      item.jitter,
      item.failureRate,
    ]);
    const csv = [columns, ...rows]
      .map((row) => row.map(escapeCell).join(","))
      .join("\r\n");
    const objectUrl = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = "speedtest-history.csv";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    setStatus("History exported as CSV", "success");
  });

  $("clear-history").addEventListener("click", () => {
    try {
      localStorage.removeItem(HISTORY_KEY);
      renderHistory();
      setStatus("Local test history cleared", "success");
    } catch {
      setStatus("Browser storage could not be cleared", "error");
    }
  });

  $("start").addEventListener("click", runTest);
  renderHistory();
})();
