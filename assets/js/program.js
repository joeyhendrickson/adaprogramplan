(function () {
  "use strict";

  var AUTHOR_KEY = "cscc-editor-name";
  var saveStatus = document.getElementById("save-status");
  var latestVersionLabel = document.getElementById("latest-version-label");
  var historyDialog = document.getElementById("history-dialog");
  var historyList = document.getElementById("history-list");
  var historyOpen = document.getElementById("history-open");
  var historyClose = document.getElementById("history-close");
  var historyUploadInput = document.getElementById("history-upload-input");
  var historyUploadBtn = document.getElementById("history-upload-btn");
  var saveVersionBtn = document.getElementById("save-version");

  var speechUtterance = null;
  var currentFields = {};
  var isSaving = false;
  var supabaseClient = null;
  var currentVersionId = null;

  function getSupabaseConfig() {
    return window.__SUPABASE_CONFIG__ || {};
  }

  function isSupabaseConfigured() {
    var config = getSupabaseConfig();
    return Boolean(config.url && config.anonKey);
  }

  function initSupabaseClient() {
    if (!isSupabaseConfigured() || typeof supabase === "undefined") {
      return null;
    }
    var config = getSupabaseConfig();
    return supabase.createClient(config.url, config.anonKey);
  }

  async function ensureSupabaseClient() {
    if (supabaseClient) {
      return supabaseClient;
    }
    if (!isSupabaseConfigured()) {
      return null;
    }

    for (var attempt = 0; attempt < 20; attempt += 1) {
      supabaseClient = initSupabaseClient();
      if (supabaseClient) {
        return supabaseClient;
      }
      await new Promise(function (resolve) {
        window.setTimeout(resolve, 100);
      });
    }

    return null;
  }

  function announce(message) {
    if (saveStatus) {
      saveStatus.textContent = message;
    }
  }

  function getAuthorName() {
    var stored = localStorage.getItem(AUTHOR_KEY);
    if (stored) {
      return stored;
    }
    var name = window.prompt("Enter your name for the edit history log:", "");
    if (name && name.trim()) {
      localStorage.setItem(AUTHOR_KEY, name.trim());
      return name.trim();
    }
    return "Anonymous";
  }

  function formatTimestamp(iso) {
    if (!iso) {
      return "Unknown time";
    }
    try {
      return new Date(iso).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    } catch (error) {
      return iso;
    }
  }

  function sourceLabel(source) {
    if (source === "save") return "Saved version";
    if (source === "upload") return "Uploaded version";
    if (source === "restore") return "Restored version";
    if (source === "initial") return "Initial version";
    return "Edited version";
  }

  function normalizeVersion(row) {
    return {
      id: row.id,
      createdAt: row.createdAt || row.created_at,
      source: row.source,
      author: row.author,
      label: row.label,
      fieldCount: row.fieldCount != null ? row.fieldCount : row.field_count,
      changedFields: row.changedFields != null ? row.changedFields : row.changed_fields,
    };
  }

  function versionTitle(version) {
    if (version.label && version.label.indexOf("Manual save") === 0) {
      return version.label;
    }
    if (version.source === "save") {
      return "Saved version · " + formatTimestamp(version.createdAt);
    }
    return sourceLabel(version.source);
  }

  function countNonEmptyFields(fields) {
    return Object.keys(fields || {}).filter(function (key) {
      return String(fields[key] || "").trim() !== "";
    }).length;
  }

  function countChangedFields(previous, current) {
    var keys = {};
    Object.keys(previous || {}).forEach(function (key) {
      keys[key] = true;
    });
    Object.keys(current || {}).forEach(function (key) {
      keys[key] = true;
    });
    return Object.keys(keys).filter(function (key) {
      return (previous[key] || "") !== (current[key] || "");
    }).length;
  }

  function collectFields() {
    var fields = {};
    document.querySelectorAll(".editable-field").forEach(function (field) {
      var key = field.getAttribute("data-storage-key");
      if (key) {
        fields[key] = field.value;
      }
    });
    return fields;
  }

  function applyFields(fields) {
    document.querySelectorAll(".editable-field").forEach(function (field) {
      var key = field.getAttribute("data-storage-key");
      if (key) {
        field.value = fields[key] || "";
        autoResize(field);
      }
    });
    currentFields = fields;
  }

  function autoResize(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = textarea.scrollHeight + "px";
  }

  async function localApiRequest(path, options) {
    var response = await fetch(path, options);
    var payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Request failed");
    }
    return payload;
  }

  async function fetchHistoryList() {
    await ensureSupabaseClient();

    if (isSupabaseConfigured()) {
      if (!supabaseClient) {
        throw new Error("Supabase client unavailable");
      }

      var result = await supabaseClient
        .from("edit_versions")
        .select("id, created_at, source, author, label, field_count, changed_fields")
        .order("created_at", { ascending: false });

      if (result.error) {
        throw result.error;
      }

      return {
        versions: (result.data || []).map(normalizeVersion),
      };
    }

    return localApiRequest("/api/history");
  }

  async function fetchCurrentVersion() {
    await ensureSupabaseClient();

    if (isSupabaseConfigured()) {
      if (!supabaseClient) {
        throw new Error("Supabase client unavailable");
      }

      var result = await supabaseClient
        .from("edit_versions")
        .select("id, created_at, source, author, label, field_count, changed_fields, fields")
        .order("created_at", { ascending: false })
        .limit(1);

      if (result.error) {
        throw result.error;
      }

      var row = result.data && result.data[0];
      if (!row) {
        throw new Error("No current version");
      }

      var version = normalizeVersion(row);
      currentVersionId = version.id;

      return {
        version: version,
        fields: row.fields || {},
      };
    }

    var current = await localApiRequest("/api/history/current");
    currentVersionId = current.version.id;
    return current;
  }

  async function createVersion(fields, source, author, label) {
    await ensureSupabaseClient();

    if (isSupabaseConfigured()) {
      if (!supabaseClient) {
        throw new Error("Supabase client unavailable");
      }

      var result = await supabaseClient.rpc("create_edit_version", {
        p_fields: fields,
        p_source: source,
        p_author: author,
        p_label: label,
      });
      if (result.error) {
        throw result.error;
      }
      return result.data;
    }

    return localApiRequest("/api/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: fields,
        source: source,
        author: author,
        label: label,
      }),
    });
  }

  async function saveManualVersion() {
    if (isSaving) {
      return;
    }
    isSaving = true;

    var fields = collectFields();
    var author = getAuthorName();
    var savedAt = new Date().toISOString();
    var label = "Manual save · " + formatTimestamp(savedAt);

    try {
      await ensureSupabaseClient();

      if (isSupabaseConfigured()) {
        if (!supabaseClient) {
          throw new Error("Supabase client unavailable");
        }

        var previous = await fetchCurrentVersion().catch(function () {
          return { fields: {} };
        });

        var insertResult = await supabaseClient
          .from("edit_versions")
          .insert({
            source: "edit",
            author: author,
            label: label,
            fields: fields,
            field_count: countNonEmptyFields(fields),
            changed_fields: countChangedFields(previous.fields || {}, fields),
          })
          .select("id, created_at, source, author, label, field_count, changed_fields")
          .single();

        if (insertResult.error) {
          throw insertResult.error;
        }

        currentFields = fields;
        currentVersionId = insertResult.data.id;
        updateLatestLabel(normalizeVersion(insertResult.data));
        announce("Version saved to edit history at " + formatTimestamp(insertResult.data.created_at) + ".");
      } else {
        var result = await createVersion(fields, "edit", author, label);
        if (!result.unchanged) {
          currentFields = fields;
          updateLatestLabel(result.version);
          announce("Version saved to edit history at " + formatTimestamp(result.version.createdAt) + ".");
        } else {
          announce("Version saved to edit history.");
        }
      }

      if (historyDialog && historyDialog.open) {
        await refreshHistory();
      }
    } catch (error) {
      announce("Unable to save to edit history. Please try again.");
    } finally {
      isSaving = false;
    }
  }

  async function restoreVersionRemote(versionId, author) {
    await ensureSupabaseClient();

    if (isSupabaseConfigured()) {
      if (!supabaseClient) {
        throw new Error("Supabase client unavailable");
      }

      var result = await supabaseClient.rpc("restore_edit_version", {
        p_version_id: versionId,
        p_author: author,
        p_label: null,
      });
      if (result.error) {
        throw result.error;
      }
      return result.data;
    }

    return localApiRequest("/api/history/" + versionId + "/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: author }),
    });
  }

  function updateLatestLabel(version) {
    if (!latestVersionLabel || !version) {
      return;
    }
    latestVersionLabel.textContent =
      "Latest: " + formatTimestamp(version.createdAt) + " · " + versionTitle(version);
  }

  function renderHistoryList(versions, activeVersionId) {
    if (!historyList) {
      return;
    }

    if (!versions.length) {
      historyList.innerHTML = '<li class="history-empty">No saved versions yet. Click Save to create one.</li>';
      return;
    }

    historyList.innerHTML = versions
      .map(function (version) {
        var isCurrent = version.id === activeVersionId;
        return (
          '<li class="history-item' +
          (isCurrent ? " is-current" : "") +
          '">' +
          '<div class="history-item-header">' +
          '<p class="history-item-title">' +
          versionTitle(version) +
          "</p>" +
          (isCurrent ? '<span class="history-badge">Current</span>' : "") +
          "</div>" +
          '<p class="history-meta">' +
          formatTimestamp(version.createdAt) +
          " · " +
          (version.author || "Anonymous") +
          "<br>" +
          (version.label || "") +
          "<br>" +
          (version.changedFields || 0) +
          " field(s) changed · " +
          (version.fieldCount || 0) +
          " field(s) with text" +
          "</p>" +
          '<div class="history-item-actions">' +
          (isCurrent
            ? ""
            : '<button type="button" class="btn btn-secondary history-restore" data-version-id="' +
              version.id +
              '">Restore this version</button>') +
          "</div>" +
          "</li>"
        );
      })
      .join("");

    historyList.querySelectorAll(".history-restore").forEach(function (button) {
      button.addEventListener("click", function () {
        restoreVersion(button.getAttribute("data-version-id"));
      });
    });
  }

  async function refreshHistory() {
    var manifest = await fetchHistoryList();
    var current = await fetchCurrentVersion();
    currentVersionId = current.version.id;
    renderHistoryList(manifest.versions || [], currentVersionId);
    updateLatestLabel(current.version);
    return manifest;
  }

  async function loadCurrentVersion() {
    try {
      var current = await fetchCurrentVersion();
      applyFields(current.fields || {});
      updateLatestLabel(current.version);
      if (isSupabaseConfigured()) {
        announce("Connected to shared edit history.");
      } else {
        announce("Loaded latest shared version from edit history.");
      }
      return current;
    } catch (error) {
      if (isSupabaseConfigured()) {
        announce("Unable to connect to Supabase edit history. Please refresh the page.");
        if (latestVersionLabel) {
          latestVersionLabel.textContent = "Supabase connection issue";
        }
      }
      currentFields = collectFields();
      return null;
    }
  }

  async function restoreVersion(versionId) {
    if (!versionId) {
      return;
    }
    var confirmed = window.confirm("Restore this previous version? A new entry will be added to the edit history.");
    if (!confirmed) {
      return;
    }

    try {
      var result = await restoreVersionRemote(versionId, getAuthorName());
      applyFields(result.fields || {});
      updateLatestLabel(result.version);
      await refreshHistory();
      announce("Restored previous version and saved it as the newest entry.");
    } catch (error) {
      announce("Unable to restore that version.");
    }
  }

  async function uploadVersion(file) {
    if (!file) {
      return;
    }

    var reader = new FileReader();
    reader.onload = async function () {
      try {
        var parsed = JSON.parse(reader.result);
        var fields = parsed.fields || parsed;
        if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
          throw new Error("Invalid file format");
        }

        var result = await createVersion(
          fields,
          "upload",
          getAuthorName(),
          "Uploaded previous version (" + file.name + ")"
        );

        applyFields(fields);
        updateLatestLabel(result.version);
        await refreshHistory();
        announce("Uploaded previous version and saved it as the newest entry.");
      } catch (error) {
        announce("Upload failed. Use a JSON file containing a fields object.");
      }
    };
    reader.readAsText(file);
  }

  function initFields() {
    document.querySelectorAll(".editable-field").forEach(function (field) {
      autoResize(field);
      field.addEventListener("input", function () {
        autoResize(field);
      });
    });
  }

  function initSaveButton() {
    if (!saveVersionBtn) {
      return;
    }
    saveVersionBtn.addEventListener("click", function () {
      saveManualVersion();
    });
  }

  function initHistoryDialog() {
    if (!historyDialog || !historyOpen) {
      return;
    }

    historyOpen.addEventListener("click", async function () {
      if (historyList) {
        historyList.innerHTML = '<li class="history-empty">Loading saved versions…</li>';
      }
      historyDialog.showModal();

      try {
        await ensureSupabaseClient();
        await refreshHistory();
      } catch (error) {
        if (historyList) {
          historyList.innerHTML = isSupabaseConfigured()
            ? '<li class="history-empty">Unable to load saved versions from Supabase.</li>'
            : '<li class="history-empty">Unable to load edit history. Run server.py for local history.</li>';
        }
      }
    });

    if (historyClose) {
      historyClose.addEventListener("click", function () {
        historyDialog.close();
      });
    }

    historyDialog.addEventListener("click", function (event) {
      if (event.target === historyDialog) {
        historyDialog.close();
      }
    });

    if (historyUploadBtn && historyUploadInput) {
      historyUploadBtn.addEventListener("click", function () {
        if (historyUploadInput.files && historyUploadInput.files[0]) {
          uploadVersion(historyUploadInput.files[0]);
          historyUploadInput.value = "";
        } else {
          announce("Choose a JSON file to upload.");
        }
      });
    }
  }

  function stopAudio() {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    announce("Audio description stopped.");
  }

  function playAudioDescription(text) {
    if (!("speechSynthesis" in window)) {
      announce("Audio description is not supported in this browser. Please read the detailed description text.");
      return;
    }

    stopAudio();
    speechUtterance = new SpeechSynthesisUtterance(text);
    speechUtterance.rate = 0.95;
    speechUtterance.pitch = 1;
    speechUtterance.onend = function () {
      announce("Audio description finished.");
    };
    speechUtterance.onerror = function () {
      announce("Unable to play audio description. Please read the detailed description text.");
    };
    window.speechSynthesis.speak(speechUtterance);
    announce("Playing audio description.");
  }

  function initAudioButtons() {
    document.querySelectorAll(".audio-desc-btn").forEach(function (button) {
      button.addEventListener("click", function () {
        var targetId = button.getAttribute("data-audio-target");
        var target = targetId ? document.getElementById(targetId) : null;
        if (target) {
          playAudioDescription(target.textContent.trim());
        }
      });
    });

    document.querySelectorAll('[data-action="stop-audio"]').forEach(function (button) {
      button.addEventListener("click", stopAudio);
    });
  }

  function initNavToggle() {
    var toggle = document.getElementById("nav-toggle");
    var list = document.getElementById("slide-nav-list");
    if (!toggle || !list) {
      return;
    }

    toggle.addEventListener("click", function () {
      var expanded = toggle.getAttribute("aria-expanded") === "true";
      var nextExpanded = !expanded;
      toggle.setAttribute("aria-expanded", String(nextExpanded));
      list.classList.toggle("is-open", nextExpanded);
      toggle.textContent = nextExpanded ? "Hide slides" : "Show slides";
    });
  }

  function initStatusBarToggle() {
    var toggle = document.getElementById("status-bar-toggle");
    var panel = document.getElementById("status-bar-panel");
    if (!toggle || !panel) {
      return;
    }

    toggle.addEventListener("click", function () {
      var expanded = toggle.getAttribute("aria-expanded") === "true";
      var nextExpanded = !expanded;
      toggle.setAttribute("aria-expanded", String(nextExpanded));
      panel.classList.toggle("is-open", nextExpanded);
      toggle.textContent = nextExpanded ? "Hide controls" : "Show controls";
    });
  }

  document.addEventListener("DOMContentLoaded", async function () {
    await ensureSupabaseClient();

    initFields();
    initSaveButton();
    initAudioButtons();
    initNavToggle();
    initStatusBarToggle();
    initHistoryDialog();
    await loadCurrentVersion();
    try {
      await refreshHistory();
    } catch (error) {
      // History panel still works; latest version label stays as set by loadCurrentVersion.
    }
  });
})();
