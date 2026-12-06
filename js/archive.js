// Archive page: look up a recruit and see every round they've been through.
// One card per person; inside it, each round is either "Now" (they're on a
// coach's list at this moment) or "Past" (it was closed out, or comes from
// an archived monthly roster). Read-only.
//
// Sources:
//   uploaded_players - rounds from the Upload page (open round = Now)
//   old_data         - frozen copies of the old monthly rosters (always Past)
// Notes and the texted flag are shared per person, so they're shown once,
// live, from player_notes / player_texted.
(function () {
  const form = document.getElementById("archive-form");
  if (!form) return;

  const input = document.getElementById("archive-q");
  const statusEl = document.getElementById("archive-status");
  const resultsEl = document.getElementById("archive-results");
  const RESULT_LIMIT = 50;
  const FETCH_LIMIT = 300;
  const CHUNK = 100;
  const sb = () => window.supabaseClient;

  const dateFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  function fmtDate(iso) {
    return iso ? dateFmt.format(new Date(iso)) : "";
  }

  function coachName(id) {
    const c = window.COACHES.find((x) => x.id === id);
    return c ? c.name : id || "";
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

  const personKey = (first, last) => window.playerNoteKey(`${first} ${last}`);

  // ---- Turning rows into people with rounds ----
  function oldDataRound(r) {
    let called = false;
    let calledAt = null;
    if (r.contacted_at) { called = true; calledAt = r.contacted_at; }
    else if (r.queue_status === "contacted" || (r.queue_status === "active" && r.checked)) called = true;
    return {
      kind: "past",
      coach: r.assigned_coach,
      called,
      calledAt,
      sortDate: r.contacted_at || r.activated_at || r.archived_at,
    };
  }

  function uploadedRound(r) {
    return {
      kind: r.archived_at ? "past" : "now",
      coach: r.assigned_coach,
      called: r.called,
      calledAt: r.called_at,
      sortDate: r.called_at || r.uploaded_at,
    };
  }

  function addPerson(people, key, name) {
    if (!people.has(key)) {
      people.set(key, { key, name, rounds: [], meta: {}, frozenNote: null, frozenTexted: null });
    }
    return people.get(key);
  }

  // ---- Rendering ----
  function roundRow(round) {
    const row = el("li", "archive-round");
    row.appendChild(el("span", "archive-round-tag " + round.kind, round.kind === "now" ? "Now" : "Past"));

    row.appendChild(el("span", "archive-round-text", coachName(round.coach)));

    const status = el("span", "archive-round-status");
    if (round.called) {
      status.appendChild(
        el("span", "archive-chip archive-chip-called", round.calledAt ? `Called ${fmtDate(round.calledAt)}` : "Called")
      );
    } else {
      status.appendChild(el("span", "archive-status-chip", round.kind === "now" ? "Not called yet" : "Not called"));
    }
    row.appendChild(status);
    return row;
  }

  function card(person, texted, note) {
    const art = el("article", "archive-card");

    const top = el("div", "archive-card-top");
    top.appendChild(el("h2", "archive-name", person.name));
    if (texted && texted.texted) {
      const chips = el("div", "archive-chips");
      const t = el("span", "archive-chip archive-chip-texted", "Texted");
      if (texted.by) t.title = `Marked by ${texted.by}`;
      chips.appendChild(t);
      top.appendChild(chips);
    }
    art.appendChild(top);

    const meta = [person.meta.rank, person.meta.gradYear && `Class of ${person.meta.gradYear}`, person.meta.phone]
      .filter(Boolean);
    if (meta.length) art.appendChild(el("p", "archive-meta", meta.join("  ·  ")));

    const rounds = [...person.rounds].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "now" ? -1 : 1;
      return new Date(b.sortDate || 0) - new Date(a.sortDate || 0);
    });
    const list = el("ul", "archive-rounds");
    rounds.forEach((r) => list.appendChild(roundRow(r)));
    art.appendChild(list);

    if (note && note.text && note.text.trim()) {
      const box = el("div", "archive-note");
      box.appendChild(el("p", "archive-note-body", note.text));
      const by = [note.by, fmtDate(note.at)].filter(Boolean).join(", ");
      if (by) box.appendChild(el("p", "archive-note-by", `Last edited ${by}`));
      art.appendChild(box);
    }
    return art;
  }

  // ---- Search ----
  let seq = 0;
  async function search(term) {
    const mine = ++seq;
    resultsEl.replaceChildren();
    term = term.trim();
    if (term.length < 2) {
      statusEl.textContent = term ? "Keep typing…" : "";
      return;
    }
    statusEl.textContent = "Searching…";

    // Strip characters that mean something in PostgREST filter syntax or
    // ilike patterns; names never need them.
    const safe = term.replace(/[%_,()*\\]/g, " ").replace(/\s+/g, " ").trim();
    const words = safe.split(" ");

    // Every word must appear in the name, in any order.
    let oldQ = sb().from("old_data").select("*");
    let upQ = sb().from("uploaded_players").select("*");
    words.forEach((w) => {
      oldQ = oldQ.ilike("full_name", `%${w}%`);
      upQ = upQ.or(`first_name.ilike.%${w}%,last_name.ilike.%${w}%`);
    });
    const [oldRes, upRes] = await Promise.all([oldQ.limit(FETCH_LIMIT), upQ.limit(FETCH_LIMIT)]);

    if (mine !== seq) return; // a newer search superseded this one
    if (oldRes.error || upRes.error) {
      console.error("[archive] search failed:", (oldRes.error || upRes.error).message);
      statusEl.textContent = "Couldn't load the archive. Please try again.";
      return;
    }

    const people = new Map();
    oldRes.data.forEach((r) => {
      const p = addPerson(people, r.player_key, r.full_name);
      p.rounds.push(oldDataRound(r));
      p.meta.rank = p.meta.rank || r.acs_rank;
      p.meta.gradYear = p.meta.gradYear || r.grad_year;
      p.meta.phone = p.meta.phone || r.mobile_phone;
      if (r.note) p.frozenNote = { text: r.note, by: r.note_updated_by, at: r.note_updated_at };
      if (r.texted) p.frozenTexted = { texted: true, by: r.texted_updated_by };
    });

    // Live ARMS details (rank, class, phone) for people from uploads.
    const armsIds = [...new Set(upRes.data.map((r) => r.arms_id))];
    const armsById = new Map();
    for (const part of chunks(armsIds, CHUNK)) {
      const { data } = await sb().from("arms").select("arms_id,grad_year,data").in("arms_id", part);
      (data || []).forEach((a) => armsById.set(a.arms_id, a));
    }
    upRes.data.forEach((r) => {
      const p = addPerson(people, personKey(r.first_name, r.last_name), `${r.first_name} ${r.last_name}`.trim());
      p.rounds.push(uploadedRound(r));
      const a = armsById.get(r.arms_id);
      if (a) {
        p.meta.rank = (a.data && a.data["ACS Rank"]) || p.meta.rank;
        p.meta.gradYear = a.grad_year || p.meta.gradYear;
        p.meta.phone = (a.data && a.data["Mobile Phone"]) || p.meta.phone;
      }
    });

    if (!people.size) {
      statusEl.textContent = `No recruits match "${term}".`;
      return;
    }

    const all = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
    const shown = all.slice(0, RESULT_LIMIT);

    // Notes + texted are shared per person and live, so read them fresh.
    const keys = shown.map((p) => p.key);
    const notes = {};
    const texted = {};
    for (const part of chunks(keys, CHUNK)) {
      const { data: nd } = await sb()
        .from("player_notes")
        .select("player_key,note,updated_by,updated_at")
        .in("player_key", part);
      (nd || []).forEach((r) => { notes[r.player_key] = { text: r.note, by: r.updated_by, at: r.updated_at }; });
      Object.assign(texted, await window.loadPlayerTexted(part));
    }
    if (mine !== seq) return;

    statusEl.textContent =
      all.length > RESULT_LIMIT
        ? `Showing the first ${RESULT_LIMIT} matches — narrow the search to see others.`
        : `${shown.length} ${shown.length === 1 ? "match" : "matches"}`;

    shown.forEach((p) => {
      resultsEl.appendChild(card(p, texted[p.key] || p.frozenTexted, notes[p.key] || p.frozenNote));
    });
  }

  let timer;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => search(input.value), 250);
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    clearTimeout(timer);
    search(input.value);
  });

  window.onCoachAuthChange((session) => {
    if (session) input.focus();
  });
})();
