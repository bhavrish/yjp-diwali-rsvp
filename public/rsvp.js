(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("rsvp"), msg = $("msg"), btn = $("submitBtn");
  const boxes = [...form.querySelectorAll('input[name="diets"]')];

  boxes.forEach((b) => b.addEventListener("change", () => {
    if (!b.checked) return;
    if (b.value === "none") boxes.forEach((o) => { if (o !== b) o.checked = false; });
    else boxes.find((o) => o.value === "none").checked = false;
  }));

  const show = (text) => { msg.textContent = text; msg.className = "msg err"; msg.hidden = false; };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    msg.hidden = true;
    const data = {
      name: form.name.value.trim(), email: form.email.value.trim(),
      diets: boxes.filter((b) => b.checked).map((b) => b.value),
      guests: Number(form.guests.value), website: form.website.value,
    };
    if (!data.name) return show("Please enter your name.");
    if (!form.email.checkValidity() || !data.email) return show("Please enter a valid email.");
    if (!data.diets.length) return show("Please choose at least one dietary option.");

    btn.disabled = true; btn.textContent = "Sending…";
    try {
      const res = await fetch("/api/rsvp", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) return show(out.error || "Something went wrong. Please try again.");
      const url = location.origin + out.editPath;
      $("thanksText").textContent =
        `Thanks, ${data.name.split(" ")[0]}! We've saved your RSVP for a party of ${data.guests}. See you in Chicago on November 6.`;
      $("editLink").value = url; $("openLink").href = out.editPath;
      $("formCard").hidden = true; $("thanks").hidden = false;
    } catch {
      show("Network error. Please check your connection and try again.");
    } finally {
      btn.disabled = false; btn.textContent = "Count me in";
    }
  });

  $("copyLink").addEventListener("click", async () => {
    const input = $("editLink");
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand("copy"); }
    $("copyLink").textContent = "Copied ✓";
  });
})();
