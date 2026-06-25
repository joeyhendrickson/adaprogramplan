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

  var speechUtterance = null;
  var currentFields = {};
  var saveTimer = null;
  var isSaving = false;
  var supabaseClient = null;

  function getSupabaseConfig() {
    return window.__SUPABASE_CONFIG__ || {};
  }

  function isSupabaseConfigured() {
    var config = getSupabaseConfig();
    return Boolean(config.url && config.anonKey);
  }

  function initSupabaseClient() {
    var config = getSupabaseConfig();
    if (!isSupabaseConfigured() || typeof supabase === "undefined") {
      return null;
    }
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

  function usingSupabase() {
    return Boolean(supabaseClient);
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
    if (source === "upload") return "Uploaded version";
    if (source === "restore") return "Restored version";
    if (source === "initial") return "Initial version";
    return "Edited version";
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
    if (isSupabaseConfigured()) {
      if (!supabaseClient) {
        throw new Error("Supabase client unavailable");
      }

      var result = await supabaseClient
        .from("edit_history")
        .select("id, createdAt, source, author, label, fieldCount, changedFields, created_at")
        .order("created_at", { ascending: false });

      if (result.error) {
        throw result.error;
      }

      return { versions: result.data || [] };
    }
    return localApiRequest("/api/history");
  }

  async function fetchCurrentVersion() {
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

      return {
        version: {
          id: row.id,
          createdAt: row.created_at,
          source: row.source,
          author: row.author,
          label: row.label,
          fieldCount: row.field_count,
          changedFields: row.changed_fields,
        },
        fields: row.fields || {},
      };
    }
    return localApiRequest("/api/history/current");
  }

  async function createVersion(fields, source, author, label) {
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

  async function restoreVersionRemote(versionId, author) {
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
    if (!latestVersionLabel || !version) return;
    latestVersionLabel.textContent =
      "Latest: " + formatTimestamp(version.createdAt) + " · " + sourceLabel(version.source);
  }

  function renderHistoryList(versions, currentVersionId) {
    if (!historyList) return;

    if (!versions.length) {
      historyList.innerHTML = '<li class="history-empty">No edit history yet.</li>';
      return;
    }

    historyList.innerHTML = versions
      .map(function (version) {
        var isCurrent = version.id === currentVersionId;
        return (
          '<li class="history-item' +
          (isCurrent ? " is-current" : "") +
          '">' +
          '<div class="history-item-header">' +
          '<p class="history-item-title">' +
          sourceLabel(version.source) +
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
    renderHistoryList(manifest.versions || [], current.version.id);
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
      } else {
        announce("Unable to load shared edit history. Using blank fields.");
      }
      currentFields = collectFields();
      return null;
    }
  }

  async function saveVersion(source, label) {
    if (isSaving) return;
    isSaving = true;

    var fields = collectFields();

    try {
      var result = await createVersion(fields, source || "edit", getAuthorName(), label || "Auto-save after text edit");

      if (!result.unchanged) {
        currentFields = fields;
        updateLatestLabel(result.version);
        await refreshHistory();
        announce("Saved new version to edit history at " + new Date().toLocaleTimeString() + ".");
      }
    } catch (error) {
      announce("Unable to save to edit history. Please try again.");
    } finally {
      isSaving = false;
    }
  }

  function scheduleSave() {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
    }
    saveTimer = window.setTimeout(function () {
      saveVersion("edit", "Auto-save after text edit");
    }, 1500);
  }

  async function restoreVersion(versionId) {
    if (!versionId) return;
    var confirmed = window.confirm("Restore this previous version? A new entry will be added to the edit history.");
    if (!confirmed) return;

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
    if (!file) return;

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
        scheduleSave();
      });
    });
  }

  function initHistoryDialog() {
    if (!historyDialog || !historyOpen) return;

    historyOpen.addEventListener("click", async function () {
      try {
        await refreshHistory();
      } catch (error) {
        if (historyList) {
          historyList.innerHTML = isSupabaseConfigured()
            ? '<li class="history-empty">Unable to load edit history from Supabase.</li>'
            : '<li class="history-empty">Unable to load edit history. Run server.py for local history.</li>';
        }
      }
      historyDialog.showModal();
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
    if (!toggle || !list) return;

    toggle.addEventListener("click", function () {
      var expanded = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!expanded));
      list.classList.toggle("is-open", !expanded);
    });
  }

  document.addEventListener("DOMContentLoaded", async function () {
    await ensureSupabaseClient();

    if (!isSupabaseConfigured() && latestVersionLabel) {
      latestVersionLabel.textContent = "Local mode — start server.py for shared history";
    }

    initFields();
    initAudioButtons();
    initNavToggle();
    initHistoryDialog();
    await loadCurrentVersion();
    try {
      await refreshHistory();
    } catch (error) {
      if (latestVersionLabel && !isSupabaseConfigured()) {
        latestVersionLabel.textContent = "Edit history unavailable";
      }
    }
  });
})();
