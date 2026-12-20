(() => {
  const $ = (id) => document.getElementById(id);
  const LABELS = { jain: "Jain", vegetarian: "Vegetarian", vegan: "Vegan", none: "No restrictions" };

  async function load() {
    const res = await fetch("/api/admin/rsvps", { credentials: "same-origin" });
    if (res.status === 401) { $("dashView").hidden = true; $("loginView").hidden = false; return; }
    if (!res.ok) { alert("Could not load RSVPs."); return; }
    const { rsvps } = await res.json();
    $("loginView").hidden = true; $("dashView").hidden = false;
    render(rsvps);
  }

  function cell(tr, text) { const td = document.createElement("td"); td.textContent = text; tr.appendChild(td); }

  function render(rsvps) {
    const tbody = $("rows"); tbody.replaceChildren();
    const tally = { jain: 0, vegetarian: 0, vegan: 0, none: 0 };
    let people = 0;
    for (const r of rsvps) {
      const diets = r.diets.split(",").filter(Boolean);
      diets.forEach((d) => { if (d in tally) tally[d] += r.guests; });
      people += r.guests;
      const tr = document.createElement("tr");
      cell(tr, r.name); cell(tr, r.email); cell(tr, diets.map((d) => LABELS[d] || d).join(", "));
      cell(tr, String(r.guests)); cell(tr, new Date(r.updated_at).toLocaleString());
      const td = document.createElement("td"); const del = document.createElement("button");
      del.type = "button"; del.className = "danger small"; del.textContent = "Delete";
      del.addEventListener("click", () => remove(r));
      td.appendChild(del); tr.appendChild(td);
      tbody.appendChild(tr);
    }
    $("empty").hidden = rsvps.length > 0;
    const stats = [["RSVPs", rsvps.length], ["Total people", people],
      ...Object.entries(tally).map(([k, v]) => [LABELS[k] + " (people)", v])];
    $("stats").replaceChildren(...stats.map(([label, n]) => {
      const d = document.createElement("div"); d.className = "stat";
      const b = document.createElement("b"); b.textContent = n;
      const s = document.createElement("span"); s.textContent = label;
      d.append(b, s); return d;
    }));
  }

  async function remove(r) {
    if (!confirm(`Delete the RSVP for ${r.name} <${r.email}>? This can't be undone.`)) return;
    const res = await fetch("/api/admin/delete", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: r.email }),
    });
    if (res.status === 401) return load();
    if (!res.ok) { alert("Could not delete that RSVP."); return; }
    load();
  }

  $("login").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginMsg").hidden = true; $("loginBtn").disabled = true;
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("password").value }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) { $("loginMsg").textContent = out.error || "Sign-in failed."; $("loginMsg").hidden = false; return; }
      $("password").value = "";
      await load();
    } finally { $("loginBtn").disabled = false; }
  });

  $("logout").addEventListener("click", async () => {
    await fetch("/api/admin/logout", { method: "POST" });
    $("dashView").hidden = true; $("loginView").hidden = false;
  });
  $("refresh").addEventListener("click", load);
  load();
})();
