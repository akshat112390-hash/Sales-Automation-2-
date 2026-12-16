const STAGES = ["new","contacted","qualified","proposal","negotiation","won","lost"];
const KEY = "leadtracker.data", SET = "leadtracker.settings";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };

let data = read(KEY, { leads: [] });
let cfg = read(SET, { key: "", model: "claude-sonnet-5-5" });
let sel = data.leads[0]?.id || null;
let busy = false;

const save = () => localStorage.setItem(KEY, JSON.stringify(data));
const lead = () => data.leads.find(l => l.id === sel);
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 3000); }

/* ---------- Claude ---------- */
async function claude(system, user, max) {
  if (!cfg.key) throw new Error("Add your Anthropic API key in Settings.");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": cfg.key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({ model: cfg.model || "claude-sonnet-5-5", max_tokens: max, system, messages: [{ role: "user", content: user }] })
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || "Request failed (" + r.status + ")");
  return j.content.filter(b => b.type === "text").map(b => b.text).join("").trim();
}

const ITEM_SYS = `You are a CRM assistant. You receive raw call notes or an email thread about a sales lead.
Reply with ONLY a JSON object (no prose, no code fences) with keys:
"summary": 2-4 factual sentences; "key_points": short strings (needs, budget, timeline, objections, decision makers);
"action_items": short task strings (include owner/date if stated); "sentiment": "positive" | "neutral" | "negative";
"suggested_stage": one of ${JSON.stringify(STAGES)}. Use only information in the text.`;
const BRIEF_SYS = `You maintain a rolling briefing on a sales lead. Given the previous briefing (may be empty) and the latest
interaction summaries (oldest first), write an updated briefing of at most 120 words: who the lead is, what they need,
current status, next steps. Plain text only.`;

function parseJSON(t) {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b < 0) throw new Error("Claude did not return structured data. Try again.");
  return JSON.parse(t.slice(a, b + 1));
}

async function process(l, it) {
  it.status = "pending"; it.error = null; render();
  try {
    const label = it.kind === "call" ? "call notes" : "email thread";
    const r = parseJSON(await claude(ITEM_SYS, `Existing briefing (context only):\n${l.summary || "(none)"}\n\nNew ${label}:\n<content>\n${it.raw}\n</content>`, 1000));
    Object.assign(it, { summary: r.summary, points: r.key_points || [], actions: r.action_items || [],
      sentiment: r.sentiment, suggested: STAGES.includes(r.suggested_stage) ? r.suggested_stage : null, status: "done" });
    const recent = l.items.filter(i => i.status === "done").sort((a, b) => a.created - b.created).slice(-5).map(i => "- " + i.summary).join("\n");
    l.summary = await claude(BRIEF_SYS, `Previous briefing:\n${l.summary || "(none)"}\n\nLatest interactions:\n${recent}`, 400);
    l.updated = Date.now();
  } catch (e) { it.status = "failed"; it.error = e.message; }
  save(); render();
}

/* ---------- Render ---------- */
function render() {
  const ls = [...data.leads].sort((a, b) => b.updated - a.updated);
  $("#leadList").innerHTML = ls.map(l => `<li><button class="lead-row" data-id="${l.id}" aria-current="${l.id === sel}">
    <b>${esc(l.name)}</b><small>${esc(l.company || "No company")} · ${esc(l.stage)}</small></button></li>`).join("");
  const l = lead(), d = $("#detail");
  if (!l) { d.innerHTML = `<div class="empty"><p>No lead selected.</p><p>Add your first lead to start logging calls and emails.</p></div>`; return; }
  const at = STAGES.indexOf(l.stage);
  const items = [...l.items].sort((a, b) => (b.when || "").localeCompare(a.when || "") || b.created - a.created);
  d.innerHTML = `
    <div class="head"><div><h2>${esc(l.name)}</h2>
      <p class="meta">${[l.company, l.email, l.phone].filter(Boolean).map(esc).join(" · ") || "No contact details"}</p></div>
      <button class="ghost small" data-act="delete">Delete lead</button></div>
    <div class="stages" role="group" aria-label="Pipeline stage">${STAGES.map((s, i) =>
      `<button data-stage="${s}" class="${s} ${i === at ? "on" : i < at && l.stage !== "lost" ? "done" : ""}" aria-pressed="${i === at}">${s}</button>`).join("")}</div>
    <div class="label">Lead briefing</div>
    <p class="brief">${l.summary ? esc(l.summary) : "Add a call note or email thread and Claude will write the briefing here."}</p>
    <div class="label">Log an interaction</div>
    <form class="add" id="addForm">
      <div class="row"><select name="kind" aria-label="Type"><option value="call">Call notes</option><option value="email">Email thread</option></select>
      <input type="date" name="when" value="${new Date().toISOString().slice(0, 10)}" aria-label="Date"></div>
      <textarea name="raw" required placeholder="Paste call notes or an email thread"></textarea>
      <div class="row"><button class="primary" ${busy ? "disabled" : ""}>Add and summarize</button></div>
    </form>
    <div class="label">History</div>
    ${items.length ? items.map(itemHTML).join("") : `<p class="meta">Nothing logged yet.</p>`}`;
}

function itemHTML(it) {
  const body = it.status === "done" ? `
    <p>${esc(it.summary)}</p>
    ${it.points?.length ? `<b>Key points</b><ul>${it.points.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    ${it.actions?.length ? `<b>Action items</b><ul>${it.actions.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    ${it.suggested && it.suggested !== lead().stage ? `<p class="meta">Suggested stage: ${esc(it.suggested)} <button class="small" data-act="apply" data-id="${it.id}">Move lead to ${esc(it.suggested)}</button></p>` : ""}`
    : it.status === "pending" ? `<p class="meta">Summarizing…</p>`
    : `<p class="err">${esc(it.error)}</p><button class="small" data-act="retry" data-id="${it.id}">Retry summary</button>`;
  return `<article class="item"><header><span class="tag">${it.kind === "call" ? "Call" : "Email"}</span><span>${esc(it.when || "")}</span>
    ${it.sentiment ? `<span class="tag ${esc(it.sentiment)}">${esc(it.sentiment)}</span>` : ""}${it.status === "failed" ? `<span class="tag failed">failed</span>` : ""}</header>
    ${body}<details><summary>Original text</summary><pre>${esc(it.raw)}</pre></details></article>`;
}

/* ---------- Events ---------- */
document.addEventListener("click", e => {
  const row = e.target.closest(".lead-row"); if (row) { sel = row.dataset.id; render(); return; }
  const st = e.target.closest("[data-stage]");
  if (st && lead()) { lead().stage = st.dataset.stage; lead().updated = Date.now(); save(); render(); return; }
  const act = e.target.closest("[data-act]"); if (!act || !lead()) return;
  const l = lead(), it = l.items.find(i => i.id === act.dataset.id);
  if (act.dataset.act === "apply") { l.stage = it.suggested; l.updated = Date.now(); save(); render(); }
  if (act.dataset.act === "retry") process(l, it);
  if (act.dataset.act === "delete" && confirm(`Delete ${l.name} and all their history?`)) {
    data.leads = data.leads.filter(x => x.id !== l.id); sel = data.leads[0]?.id || null; save(); render();
  }
});

document.addEventListener("submit", async e => {
  if (e.target.id !== "addForm") return;
  e.preventDefault();
  const f = new FormData(e.target), l = lead();
  const it = { id: uid(), kind: f.get("kind"), raw: f.get("raw").trim(), when: f.get("when"), created: Date.now(), status: "pending" };
  l.items.push(it); busy = true; save();
  await process(l, it); busy = false; render();
  if (it.status === "failed") toast(it.error);
});

$("#newLeadBtn").onclick = () => { $("#leadForm").reset(); $("#leadDlg").showModal(); };
$("#leadForm").addEventListener("submit", e => {
  if (e.submitter?.value !== "ok") return;
  const f = Object.fromEntries(new FormData(e.target));
  const l = { id: uid(), name: f.name.trim(), company: f.company.trim(), email: f.email.trim(), phone: f.phone.trim(),
    stage: "new", summary: "", items: [], created: Date.now(), updated: Date.now() };
  data.leads.push(l); sel = l.id; save(); render();
});

$("#settingsBtn").onclick = () => { const f = $("#setForm"); f.key.value = cfg.key; f.model.value = cfg.model; $("#setDlg").showModal(); };
$("#setForm").addEventListener("submit", e => {
  if (e.submitter?.value !== "ok") return;
  cfg = { key: e.target.key.value.trim(), model: e.target.model.value.trim() || "claude-sonnet-5-5" };
  localStorage.setItem(SET, JSON.stringify(cfg)); toast("Settings saved");
});

$("#exportBtn").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = "leads-backup.json"; a.click(); URL.revokeObjectURL(a.href);
};
$("#importFile").onchange = async e => {
  try {
    const j = JSON.parse(await e.target.files[0].text());
    if (!Array.isArray(j.leads)) throw new Error();
    data = j; sel = data.leads[0]?.id || null; save(); render(); toast("Leads imported");
  } catch { toast("That file is not a valid Lead Tracker backup."); }
  e.target.value = "";
};

render();
