(() => {
  const $ = (id) => document.getElementById(id);
  const token = location.hash.slice(1);
  const form = $("edit"), msg = $("msg");
  const boxes = [...form.querySelectorAll('input[name="diets"]')];

  const show = (text, ok) => { msg.textContent = text; msg.className = ok ? "msg ok" : "msg err"; msg.hidden = false; };
  const invalid = (text) => {
    $("loading").hidden = true; $("formCard").hidden = true; $("invalid").hidden = false;
    if (text) $("invalidText").textContent = text;
  };
  const post = (path, extra = {}) => fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, ...extra }),
  });

  boxes.forEach((b) => b.addEventListener("change", () => {
    if (!b.checked) return;
    if (b.value === "none") boxes.forEach((o) => { if (o !== b) o.checked = false; });
    else boxes.find((o) => o.value === "none").checked = false;
  }));

  async function load() {
    if (!token) return invalid("This page needs your private edit link. Check the link you saved after RSVPing.");
    const res = await post("/api/rsvp/lookup");
    if (!res.ok) return invalid();
    const { rsvp } = await res.json();
    $("email").value = rsvp.email; $("name").value = rsvp.name; $("guests").value = String(rsvp.guests);
    const diets = rsvp.diets.split(",");
    boxes.forEach((b) => { b.checked = diets.includes(b.value); });
    $("loading").hidden = true; $("formCard").hidden = false;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault(); msg.hidden = true;
    const data = { name: $("name").value.trim(), diets: boxes.filter((b) => b.checked).map((b) => b.value), guests: Number($("guests").value) };
    if (!data.name) return show("Please enter your name.");
    if (!data.diets.length) return show("Please choose at least one dietary option.");
    $("saveBtn").disabled = true;
    try {
      const res = await post("/api/rsvp/update", data);
      const out = await res.json().catch(() => ({}));
      if (res.status === 404) return invalid();
      if (!res.ok) return show(out.error || "Couldn't save. Please try again.");
      show("Saved ✓ Your RSVP is updated.", true);
    } catch { show("Network error. Please try again."); }
    finally { $("saveBtn").disabled = false; }
  });

  $("cancelBtn").addEventListener("click", async () => {
    if (!confirm("Cancel your RSVP? This removes it completely.")) return;
    $("cancelBtn").disabled = true;
    try {
      const res = await post("/api/rsvp/cancel");
      if (!res.ok && res.status !== 404) { show("Couldn't cancel. Please try again."); return; }
      $("formCard").hidden = true; $("cancelled").hidden = false;
    } catch { show("Network error. Please try again."); }
    finally { $("cancelBtn").disabled = false; }
  });

  load().catch(() => invalid("Couldn't load your RSVP. Please refresh."));
})();
