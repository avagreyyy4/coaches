// Upload page: read a sheet of ARMS ID + first + last name, check every ID
// against the synced ARMS data, let the uploader pick a coach for each
// player, then save the assignments to uploaded_players.
(function () {
  const form = document.getElementById("upload-form");
  if (!form) return;

  const fileInput = document.getElementById("upload-file");
  const statusEl = document.getElementById("upload-status");
  const previewEl = document.getElementById("upload-preview");
  const rowsEl = document.getElementById("upload-rows");
  const bulkSelect = document.getElementById("upload-bulk-coach");
  const bulkApply = document.getElementById("upload-bulk-apply");
  const saveBtn = document.getElementById("upload-save");
  const cancelBtn = document.getElementById("upload-cancel");

  const sb = () => window.supabaseClient;
  const CHUNK = 150;

  let players = []; // { armsId, first, last, arms, currentCoach, select }

  function coachName(id) {
    const c = window.COACHES.find((x) => x.id === id);
    return c ? c.name : id;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function chunks(arr, n) {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  function coachOptions(select, placeholder) {
    select.appendChild(new Option(placeholder, ""));
    window.COACHES.filter((c) => !c.todos).forEach((c) => select.appendChild(new Option(c.name, c.id)));
  }
  coachOptions(bulkSelect, "Choose a coach");

  // ---- Reading the sheet ----
  const norm = (v) => String(v == null ? "" : v).toLowerCase().replace(/[^a-z0-9]/g, "");
  const ID_HEADS = ["id", "armsid", "playerid", "recruitid"];
  const FIRST_HEADS = ["firstname", "first"];
  const LAST_HEADS = ["lastname", "last"];

  function cleanId(v) {
    if (typeof v === "number") return String(Math.trunc(v));
    return String(v == null ? "" : v).trim().replace(/\.0+$/, "");
  }

  function parseSheet(rows) {
    // The header may not be the very first row; look in the first ten.
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const heads = rows[i].map(norm);
      const idCol = heads.findIndex((h) => ID_HEADS.includes(h));
      const firstCol = heads.findIndex((h) => FIRST_HEADS.includes(h));
      const lastCol = heads.findIndex((h) => LAST_HEADS.includes(h));
      if (idCol < 0 || firstCol < 0 || lastCol < 0) continue;

      const byId = new Map(); // a repeated ID keeps its last row
      for (const r of rows.slice(i + 1)) {
        const armsId = cleanId(r[idCol]);
        if (!armsId) continue;
        byId.set(armsId, {
          armsId,
          first: String(r[firstCol] == null ? "" : r[firstCol]).trim(),
          last: String(r[lastCol] == null ? "" : r[lastCol]).trim(),
        });
      }
      return [...byId.values()];
    }
    return null;
  }

  async function fetchByIds(table, columns, ids, openOnly) {
    const out = [];
    for (const part of chunks(ids, CHUNK)) {
      let q = sb().from(table).select(columns).in("arms_id", part);
      if (openOnly) q = q.is("archived_at", null); // only the round that's live now
      const { data, error } = await q;
      if (error) throw error;
      out.push(...data);
    }
    return out;
  }

  // ---- Preview table ----
  function lastNameMatches(p) {
    if (!p.arms || !p.last) return true;
    return p.arms.full_name.toLowerCase().includes(p.last.toLowerCase());
  }

  function renderPreview() {
    rowsEl.replaceChildren();
    players.forEach((p) => {
      const tr = document.createElement("tr");

      const sheetCell = el("td");
      sheetCell.appendChild(el("div", "upload-name", `${p.first} ${p.last}`.trim() || "(no name)"));
      sheetCell.appendChild(el("div", "upload-sub", `ID ${p.armsId}`));
      tr.appendChild(sheetCell);

      const armsCell = el("td");
      if (p.arms) {
        armsCell.appendChild(el("div", "upload-name", p.arms.full_name));
        armsCell.appendChild(el("div", "upload-sub", p.arms.grad_year ? `Class of ${p.arms.grad_year}` : ""));
        if (!lastNameMatches(p)) {
          armsCell.appendChild(el("div", "upload-flag", "Name differs from the sheet"));
        }
      } else {
        armsCell.appendChild(el("div", "upload-flag", "Not found in ARMS"));
      }
      tr.appendChild(armsCell);

      const nowCell = el("td");
      if (p.open) {
        nowCell.appendChild(el("div", "upload-name", coachName(p.open.assigned_coach)));
        nowCell.appendChild(
          el("div", "upload-sub", p.open.called ? "Called — starts a new round" : "Not called yet")
        );
      }
      tr.appendChild(nowCell);

      const selCell = el("td");
      const select = document.createElement("select");
      select.setAttribute("aria-label", `Coach for ${p.first} ${p.last}`);
      coachOptions(select, p.arms ? "Choose" : "Skipped");
      select.disabled = !p.arms;
      select.addEventListener("change", updateSaveState);
      p.select = select;
      selCell.appendChild(select);
      tr.appendChild(selCell);

      rowsEl.appendChild(tr);
    });
    updateSaveState();
  }

  function chosen() {
    return players.filter((p) => p.arms && p.select.value);
  }

  function updateSaveState() {
    const n = chosen().length;
    saveBtn.disabled = n === 0;
    saveBtn.textContent = n ? `Assign ${n} ${n === 1 ? "player" : "players"}` : "Assign players";
  }

  function reset(message) {
    players = [];
    rowsEl.replaceChildren();
    previewEl.hidden = true;
    fileInput.value = "";
    bulkSelect.value = "";
    statusEl.textContent = message || "";
  }

  // ---- Events ----
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    previewEl.hidden = true;
    statusEl.textContent = "Reading the sheet…";

    try {
      const wb = window.XLSX.read(await file.arrayBuffer(), { type: "array" });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" });
      const parsed = parseSheet(rows);
      if (!parsed) {
        statusEl.textContent = "Couldn't find the columns. The sheet needs headings named ID, First name and Last name.";
        return;
      }
      if (!parsed.length) {
        statusEl.textContent = "The sheet has no players in it.";
        return;
      }

      statusEl.textContent = `Checking ${parsed.length} players against ARMS…`;
      const ids = parsed.map((p) => p.armsId);
      const [armsRows, existing] = await Promise.all([
        fetchByIds("arms", "arms_id,full_name,grad_year", ids),
        fetchByIds("uploaded_players", "id,arms_id,assigned_coach,called", ids, true),
      ]);
      const armsById = new Map(armsRows.map((r) => [r.arms_id, r]));
      const openById = new Map(existing.map((r) => [r.arms_id, r]));

      players = parsed.map((p) => ({
        ...p,
        arms: armsById.get(p.armsId) || null,
        open: openById.get(p.armsId) || null, // the round they're in right now, if any
      }));
      const missing = players.filter((p) => !p.arms).length;
      statusEl.textContent =
        `${players.length} players in the sheet.` +
        (missing ? ` ${missing} not found in ARMS and will be skipped.` : " All found in ARMS.");
      renderPreview();
      previewEl.hidden = false;
    } catch (err) {
      console.error("[upload] failed to read the sheet:", err);
      statusEl.textContent = "Couldn't read that file. Use a .csv or .xlsx sheet and try again.";
    }
  });

  bulkApply.addEventListener("click", () => {
    if (!bulkSelect.value) return;
    players.forEach((p) => { if (p.arms) p.select.value = bulkSelect.value; });
    updateSaveState();
  });

  cancelBtn.addEventListener("click", () => reset(""));

  saveBtn.addEventListener("click", async () => {
    const picks = chosen();
    if (!picks.length) return;
    saveBtn.disabled = true;
    statusEl.textContent = "Saving…";

    const { data: { session } } = await sb().auth.getSession();
    const by = session && session.user ? session.user.email : null;
    const fail = () => {
      statusEl.textContent = "Couldn't finish saving. Anything already saved is fine to leave. Check the coach pages, then upload the sheet again.";
      saveBtn.disabled = false;
    };

    // A player who was already called starts a NEW round: close the old one
    // (keeps its call date for the Archive) and open a fresh one. Someone not
    // called yet is just moved to the new coach. New people are added.
    const closeIds = picks.filter((p) => p.open && p.open.called).map((p) => p.open.id);
    const moves = picks.filter(
      (p) => p.open && !p.open.called && p.open.assigned_coach !== p.select.value
    );
    const adds = picks
      .filter((p) => !p.open || p.open.called)
      .map((p) => ({
        arms_id: p.armsId,
        first_name: p.first,
        last_name: p.last,
        assigned_coach: p.select.value,
        uploaded_by: by,
      }));

    for (const part of chunks(closeIds, CHUNK)) {
      const { error } = await sb()
        .from("uploaded_players")
        .update({ archived_at: new Date().toISOString() })
        .in("id", part);
      if (error) { console.error("[upload] close failed:", error.message); return fail(); }
    }
    for (const p of moves) {
      const { error } = await sb()
        .from("uploaded_players")
        .update({ assigned_coach: p.select.value, first_name: p.first, last_name: p.last, uploaded_by: by })
        .eq("id", p.open.id);
      if (error) { console.error("[upload] move failed:", error.message); return fail(); }
    }
    for (const part of chunks(adds, CHUNK)) {
      const { error } = await sb().from("uploaded_players").insert(part);
      if (error) { console.error("[upload] insert failed:", error.message); return fail(); }
    }

    const left = players.length - picks.length;
    reset(
      `Assigned ${picks.length} ${picks.length === 1 ? "player" : "players"}.` +
        (left ? ` ${left} left out (not found in ARMS or no coach chosen).` : "")
    );
  });
})();
