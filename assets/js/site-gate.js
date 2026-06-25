(function () {
  "use strict";

  var AUTH_KEY = "cscc-site-auth";
  var PASSWORD = "CSCC";

  function isAuthenticated() {
    try {
      return sessionStorage.getItem(AUTH_KEY) === "1";
    } catch (error) {
      return false;
    }
  }

  function unlockSite() {
    document.documentElement.classList.add("site-unlocked");

    var gate = document.getElementById("site-gate");
    var shell = document.getElementById("site-shell");

    if (gate) {
      gate.hidden = true;
    }
    if (shell) {
      shell.hidden = false;
      shell.removeAttribute("aria-hidden");
    }
  }

  function lockSite() {
    document.documentElement.classList.remove("site-unlocked");

    var shell = document.getElementById("site-shell");
    if (shell) {
      shell.hidden = true;
      shell.setAttribute("aria-hidden", "true");
    }
  }

  function initGate() {
    var form = document.getElementById("site-gate-form");
    var input = document.getElementById("site-gate-password");
    var error = document.getElementById("site-gate-error");

    if (isAuthenticated()) {
      unlockSite();
      return;
    }

    lockSite();

    if (!form || !input) {
      return;
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();

      if (input.value === PASSWORD) {
        try {
          sessionStorage.setItem(AUTH_KEY, "1");
        } catch (storageError) {
          // Continue even if session storage is unavailable.
        }
        if (error) {
          error.hidden = true;
        }
        unlockSite();
        return;
      }

      if (error) {
        error.hidden = false;
      }
      input.value = "";
      input.focus();
    });

    window.setTimeout(function () {
      input.focus();
    }, 0);
  }

  document.addEventListener("DOMContentLoaded", initGate);
})();
