// /account/ page: request a magic sign-in link, then add/remove Contact Enrichment.
(function () {
  var form = document.getElementById("account-request");
  var status = document.getElementById("account-status");
  var panel = document.getElementById("account-panel");
  if (!form || !panel) return;
  var token = new URLSearchParams(location.search).get("token") || "";

  function post(body) {
    return fetch("/api/account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function say(msg) { if (status) status.textContent = msg || ""; }

  function render(d, message) {
    form.hidden = true;
    panel.hidden = false;
    var plan = d.planLabel + (d.plan === "state" && d.stateCode ? " (" + d.stateCode + ")" : "");
    var billing = d.billingInterval === "annual" ? "Annual (paid upfront)" : "Monthly";
    var library = d.libraryAccess
      ? "Full library included — your file covers the entire active queue plus new adds."
      : "Last month + current month. The full library queue is included with annual billing, or as a one-time add-on at checkout.";
    var html = "<h2>Your subscription</h2>" +
      "<p><strong>" + esc(plan) + "</strong> · " + esc(billing) + " · " + esc(d.email) + " · status: " + esc(d.status) + "</p>" +
      "<p>Library access: <strong>" + (d.libraryAccess ? "full library" : "trailing 30 days") + "</strong> — " + esc(library) + "</p>" +
      "<p>Contact Enrichment: <strong>" + (d.enriched ? "on (+" + esc(d.enrichLabel) + ")" : "off") + "</strong></p>" +
      "<p>Email cadence: <strong>" + esc(d.deliveryCadence || (d.plan === "national" ? "daily" : "weekly")) + "</strong>" +
      ((d.deliveryCadence || (d.plan === "national" ? "daily" : "weekly")) === "weekly" ? " — one digest every Monday." : " — only on days with new names, never an empty daily email.") + "</p>" +
      '<button class="btn btn-outline" id="cadence-toggle" type="button">Switch to ' + ((d.deliveryCadence || (d.plan === "national" ? "daily" : "weekly")) === "weekly" ? "daily (new names only)" : "weekly (Mondays)") + "</button> ";
    if (d.enriched) {
      html += "<p>Your CSV includes best-known decision-maker name, role, phone and/or email, confidence, and evidence columns.</p>" +
        '<button class="btn btn-outline" id="enrich-toggle" type="button">Remove Contact Enrichment</button>';
    } else {
      html += "<p>Add Contact Enrichment for <strong>+" + esc(d.enrichLabel) + "</strong> (prorated today) and your next CSV gains best-known decision-maker name, role, phone and/or email, confidence, and evidence columns on every new lead.</p>" +
        '<button class="btn btn-primary" id="enrich-toggle" type="button">Add Contact Enrichment – +$' + d.enrichAmount + "/mo</button>";
    }
    html += '<p class="form-status" id="panel-status" role="status" aria-live="polite">' + esc(message || "") + "</p>";
    panel.innerHTML = html;
    var cbtn = document.getElementById("cadence-toggle");
    if (cbtn) cbtn.addEventListener("click", function () {
      var next = (d.deliveryCadence || (d.plan === "national" ? "daily" : "weekly")) === "weekly" ? "daily" : "weekly";
      cbtn.disabled = true; cbtn.textContent = "Working…";
      post({ action: "set-cadence", cadence: next, token: token }).then(function (res) {
        if (res && res.ok) render(res, res.message);
        else { cbtn.disabled = false; var ps = document.getElementById("panel-status"); if (ps) ps.textContent = (res && res.error) || "Something went wrong."; }
      });
    });
    var btn = document.getElementById("enrich-toggle");
    btn.addEventListener("click", function () {
      btn.disabled = true;
      btn.textContent = "Working…";
      post({ action: d.enriched ? "remove-enrichment" : "add-enrichment", token: token }).then(function (res) {
        if (res && res.ok) render(res, res.message);
        else {
          btn.disabled = false;
          btn.textContent = d.enriched ? "Remove Contact Enrichment" : "Add Contact Enrichment – +" + d.enrichLabel;
          var ps = document.getElementById("panel-status");
          if (ps) ps.textContent = (res && res.error) || "Something went wrong. Please try again.";
        }
      }).catch(function () {
        btn.disabled = false;
        var ps = document.getElementById("panel-status");
        if (ps) ps.textContent = "Network error. Please try again.";
      });
    });
  }

  if (token) {
    say("Signing you in…");
    post({ action: "status", token: token }).then(function (d) {
      if (d && d.ok) { say(""); render(d); }
      else say((d && d.error) || "That sign-in link is invalid or expired. Request a new one below.");
    }).catch(function () { say("Network error. Please try again."); });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var email = form.email.value.trim();
    var hp = form.company_website ? form.company_website.value : "";
    if (!email) { say("Please enter your subscription email."); return; }
    say("Sending…");
    post({ action: "request", email: email, company_website: hp }).then(function (d) {
      say((d && (d.message || d.error)) || "If that email has an active subscription, a sign-in link is on its way.");
    }).catch(function () { say("Network error. Please try again."); });
  });
})();
