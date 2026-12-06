// "To do" panel (MW's page): anyone logged in can add a to-do with a short
// header ("Add x to x") and a note describing what's needed, tick it off,
// edit the note, or remove it. Stored in the `todos` table.
(function () {
  const listEl = document.getElementById("todo-list");
  if (!listEl) return;

  const form = document.getElementById("todo-form");
  const titleInput = document.getElementById("todo-title");
  const noteInput = document.getElementById("todo-note");
  const addBtn = document.getElementById("todo-add");
  const emptyEl = document.getElementById("todo-empty");
  const formStatus = document.getElementById("todo-form-status");

  const coachId = window.COACH_ID;
  const sb = () => window.supabaseClient;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function syncEmpty() {
    emptyEl.hidden = listEl.children.length > 0;
  }

  function buildTodo(t) {
    const item = el("div", "todo" + (t.done ? " done" : ""));

    const head = el("div", "player-head");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = t.done;
    box.setAttribute("aria-label", `Done: ${t.title}`);
    box.addEventListener("change", async () => {
      const want = box.checked;
      item.classList.toggle("done", want);
      const { error } = await sb()
        .from("todos")
        .update({ done: want, done_at: want ? new Date().toISOString() : null })
        .eq("id", t.id);
      if (error) {
        console.error("[todos] failed to save:", error.message);
        box.checked = !want;
        item.classList.toggle("done", !want);
      }
    });
    head.appendChild(box);
    head.appendChild(el("div", "todo-title", t.title));
    item.appendChild(head);

    const body = el("div", "player-body");

    const noteBox = document.createElement("textarea");
    noteBox.className = "todo-note";
    noteBox.rows = 2;
    noteBox.maxLength = 2000;
    noteBox.placeholder = "Add a note";
    noteBox.value = t.note;
    noteBox.setAttribute("aria-label", `Note for ${t.title}`);
    const status = el("span", "player-note-status");
    status.setAttribute("aria-live", "polite");
    let saved = t.note;
    let timer;
    async function saveNote() {
      clearTimeout(timer);
      if (noteBox.value === saved) return;
      const value = noteBox.value;
      status.textContent = "Saving…";
      const { error } = await sb().from("todos").update({ note: value }).eq("id", t.id);
      if (error) {
        console.error("[todos] failed to save note:", error.message);
        status.textContent = "Not saved — retry";
      } else {
        saved = value;
        status.textContent = "Saved";
      }
    }
    noteBox.addEventListener("input", () => {
      status.textContent = "";
      clearTimeout(timer);
      timer = setTimeout(saveNote, 800);
    });
    noteBox.addEventListener("blur", saveNote);
    body.appendChild(noteBox);
    body.appendChild(status);

    // Two clicks to remove, no pop-up.
    const remove = el("button", "player-remove", "Remove");
    remove.type = "button";
    let armed = null;
    remove.addEventListener("click", async () => {
      if (!armed) {
        remove.textContent = "Click again to remove";
        armed = setTimeout(() => {
          armed = null;
          remove.textContent = "Remove";
        }, 3000);
        return;
      }
      clearTimeout(armed);
      const { error } = await sb().from("todos").delete().eq("id", t.id);
      if (error) {
        console.error("[todos] failed to remove:", error.message);
        armed = null;
        remove.textContent = "Couldn't remove — retry";
        return;
      }
      item.remove();
      syncEmpty();
    });
    body.appendChild(remove);

    item.appendChild(body);
    return item;
  }

  async function load() {
    const { data, error } = await sb()
      .from("todos")
      .select("*")
      .eq("coach", coachId)
      .order("done", { ascending: true })
      .order("created_at", { ascending: false });
    if (error) {
      console.error("[todos] failed to load:", error.message);
      emptyEl.textContent = "Couldn't load the to-dos. Please refresh.";
      emptyEl.hidden = false;
      return;
    }
    listEl.replaceChildren();
    data.forEach((t) => listEl.appendChild(buildTodo(t)));
    emptyEl.textContent = "Nothing to do";
    syncEmpty();
  }

  function updateAddState() {
    addBtn.disabled = !titleInput.value.trim();
  }
  titleInput.addEventListener("input", updateAddState);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = titleInput.value.trim();
    if (!title) return;
    addBtn.disabled = true;
    formStatus.textContent = "";

    const { data: { session } } = await sb().auth.getSession();
    const { data, error } = await sb()
      .from("todos")
      .insert({
        coach: coachId,
        title,
        note: noteInput.value.trim(),
        created_by: session && session.user ? session.user.email : null,
      })
      .select()
      .single();
    if (error) {
      console.error("[todos] failed to add:", error.message);
      formStatus.textContent = "Couldn't add that. Please try again.";
      updateAddState();
      return;
    }
    listEl.prepend(buildTodo(data));
    titleInput.value = "";
    noteInput.value = "";
    updateAddState();
    syncEmpty();
    titleInput.focus();
  });

  window.onCoachAuthChange((session) => {
    if (session) load();
  });
})();
