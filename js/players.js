// Players panel on each coach page: everyone uploaded and assigned to this
// coach, with their live ARMS info, what's missing, a Called box, a shared
// Texted flag and a shared notes box.
(function () {
  const listEl = document.getElementById("players-list");
  const emptyEl = document.getElementById("players-empty");
  if (!listEl) return;

  const coachId = window.COACH_ID;
  const sb = () => window.supabaseClient;
  const CHUNK = 100;

  // ARMS ranks that take a recruit out of the pool; same rule the old
  // roster used, so a dropped recruit disappears from the list.
  const OUT = ["dropped", "nfu", "gradeslow"];

  function chunks(arr, n) {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  async function load() {
    const { data: rows, error } = await sb()
      .from("uploaded_players")
      .select("*")
      .eq("assigned_coach", coachId)
      .is("archived_at", null) // open round only; closed rounds live in the Archive
      .order("last_name", { ascending: true })
      .order("first_name", { ascending: true });
    if (error) {
      console.error("[players] failed to load:", error.message);
      emptyEl.textContent = "Couldn't load players. Please refresh.";
      emptyEl.hidden = false;
      return;
    }

    const ids = rows.map((r) => r.arms_id);
    const armsById = new Map();
    for (const part of chunks(ids, CHUNK)) {
      const { data, error: e } = await sb()
        .from("arms")
        .select("arms_id,full_name,grad_year,data")
        .in("arms_id", part);
      if (e) console.error("[players] failed to load ARMS info:", e.message);
      (data || []).forEach((a) => armsById.set(a.arms_id, a));
    }

    const players = rows
      .map((r) => {
        const arms = armsById.get(r.arms_id) || null;
        const d = (arms && arms.data) || {};
        const rank = d["ACS Rank"] || "";
        return {
          row: r,
          arms,
          rank,
          phone: d["Mobile Phone"] || "",
          gradYear: arms ? arms.grad_year : "",
          out: OUT.includes(String(rank).replace(/\s/g, "").toLowerCase()),
          key: window.playerNoteKey(`${r.first_name} ${r.last_name}`),
        };
      })
      .filter((p) => !p.out);

    const keys = players.map((p) => p.key);
    const notes = {};
    const texted = {};
    for (const part of chunks(keys, CHUNK)) {
      Object.assign(notes, await window.loadPlayerNotes(part));
      Object.assign(texted, await window.loadPlayerTexted(part));
    }

    listEl.replaceChildren();
    emptyEl.hidden = players.length > 0;
    emptyEl.textContent = "Empty";
    players.forEach((p) => listEl.appendChild(buildPlayer(p, notes[p.key] || "", texted[p.key] || {})));
  }

  function buildPlayer(p, note, texted) {
    const name = `${p.row.first_name} ${p.row.last_name}`.trim();
    const item = el("div", "player" + (p.row.called ? " done" : ""));

    // Called
    const head = el("div", "player-head");
    const called = document.createElement("input");
    called.type = "checkbox";
    called.checked = p.row.called;
    called.setAttribute("aria-label", `Called ${name}`);
    called.addEventListener("change", async () => {
      const want = called.checked;
      item.classList.toggle("done", want);
      const { error } = await sb()
        .from("uploaded_players")
        .update({ called: want, called_at: want ? new Date().toISOString() : null })
        .eq("id", p.row.id);
      if (error) {
        console.error("[players] failed to save called:", error.message);
        called.checked = !want;
        item.classList.toggle("done", !want);
      }
    });
    head.appendChild(called);
    head.appendChild(el("div", "player-name", p.gradYear ? `${name} (${p.gradYear})` : name));
    item.appendChild(head);

    const body = el("div", "player-body");
    if (!p.arms) body.appendChild(el("div", "player-missing", "Not found in ARMS right now"));
    if (p.rank) body.appendChild(el("div", "player-meta", p.rank));
    if (p.phone) body.appendChild(el("div", "player-meta", p.phone));

    if (p.arms) {
      const missing = window.missingFieldsFor({
        grad_year: p.gradYear,
        arms_data: p.arms.data,
        mobile_phone: p.phone,
      });
      if (missing.length) {
        const m = el("div", "player-missing");
        m.appendChild(el("span", "player-missing-label", "Missing:"));
        m.appendChild(document.createTextNode(" " + missing.join(", ")));
        body.appendChild(m);
      }
    }

    // Texted (shared flag, same one the old list used)
    const textedWrap = el("label", "player-texted");
    const textedBox = document.createElement("input");
    textedBox.type = "checkbox";
    textedBox.checked = !!texted.texted;
    const textedStatus = el("span", "player-texted-status");
    textedStatus.setAttribute("aria-live", "polite");
    textedBox.addEventListener("change", async () => {
      const want = textedBox.checked;
      const ok = await window.setPlayerTexted(p.key, want);
      if (ok) {
        textedStatus.textContent = "";
      } else {
        textedBox.checked = !want;
        textedStatus.textContent = "Not saved — retry";
      }
    });
    textedWrap.appendChild(textedBox);
    textedWrap.appendChild(el("span", null, "Texted"));
    textedWrap.appendChild(textedStatus);
    body.appendChild(textedWrap);

    // Notes (shared, saved as you type)
    const noteWrap = el("div", "player-note");
    const noteBox = document.createElement("textarea");
    noteBox.rows = 2;
    noteBox.maxLength = 1000;
    noteBox.placeholder = "Notes";
    noteBox.value = note;
    noteBox.setAttribute("aria-label", `Notes for ${name}`);
    const noteStatus = el("span", "player-note-status");
    noteStatus.setAttribute("aria-live", "polite");
    let saved = note;
    let timer;
    async function saveNote() {
      clearTimeout(timer);
      if (noteBox.value === saved) return;
      const value = noteBox.value;
      noteStatus.textContent = "Saving…";
      const ok = await window.setPlayerNote(p.key, value);
      if (ok) {
        saved = value;
        noteStatus.textContent = "Saved";
      } else {
        noteStatus.textContent = "Not saved — retry";
      }
    }
    noteBox.addEventListener("input", () => {
      noteStatus.textContent = "";
      clearTimeout(timer);
      timer = setTimeout(saveNote, 800);
    });
    noteBox.addEventListener("blur", saveNote);
    noteWrap.appendChild(noteBox);
    noteWrap.appendChild(noteStatus);
    body.appendChild(noteWrap);

    // Remove from this coach's list (two clicks, no pop-up). Someone already
    // called is closed out into the Archive instead of deleted, so the call
    // is never lost; someone not called yet is just deleted (a mistake).
    const remove = el("button", "player-remove", "Remove from list");
    remove.type = "button";
    let armed = null;
    remove.addEventListener("click", async () => {
      if (!armed) {
        remove.textContent = "Click again to remove";
        armed = setTimeout(() => {
          armed = null;
          remove.textContent = "Remove from list";
        }, 3000);
        return;
      }
      clearTimeout(armed);
      const { error } = p.row.called
        ? await sb().from("uploaded_players").update({ archived_at: new Date().toISOString() }).eq("id", p.row.id)
        : await sb().from("uploaded_players").delete().eq("id", p.row.id);
      if (error) {
        console.error("[players] failed to remove:", error.message);
        armed = null;
        remove.textContent = "Couldn't remove — retry";
        return;
      }
      item.remove();
      if (!listEl.children.length) emptyEl.hidden = false;
    });
    body.appendChild(remove);

    item.appendChild(body);
    return item;
  }

  window.onCoachAuthChange((session) => {
    if (session) load();
  });
})();
