const $ = (id) => document.getElementById(id);
if (location.hash) {
  sessionStorage.key = location.hash.slice(1);
  history.replaceState(null, "", "/");
}
async function api(route, data = {}) {
  const res = await fetch("/" + route, {
    method: "POST",
    headers: { Authorization: "Bearer " + sessionStorage.key },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok)
    throw Error(result.error || "서버에 표시된 관리 주소로 다시 접속하세요.");
  return result;
}
const sample = [
  { id: "main", type: "tab", label: "Hello Flow" },
  {
    id: "input",
    type: "http in",
    z: "main",
    method: "get",
    url: "/hello",
    x: 110,
    y: 80,
    wires: [["msg"]],
  },
  {
    id: "msg",
    type: "change",
    z: "main",
    rules: [
      { t: "set", p: "payload", pt: "msg", to: "Hello Flow", tot: "str" },
    ],
    x: 320,
    y: 80,
    wires: [["out"]],
  },
  { id: "out", type: "http response", z: "main", x: 510, y: 80, wires: [] },
];
let items = [],
  selected,
  signature = "";
const drafts = new Map();
function load(flows, label) {
  $("editor").value = JSON.stringify(flows, null, 2);
  $("draft").textContent = label;
  drafts.set(selected.id, [$("editor").value, label]);
}
$("editor").oninput = () => {
  drafts.set(selected.id, [$("editor").value, "수정한 초안"]);
  $("draft").textContent = "수정한 초안";
};
function reset() {
  const v = selected.versions;
  load(
    v.at(-1)?.flows || sample,
    v.length ? "v" + v.length : "예제 · GET /hello",
  );
}
function render() {
  const d = items.find((x) => x.id === $("devices").value);
  if (!d) return;
  const changed = d.id !== selected?.id;
  selected = d;
  if (changed) {
    const draft = drafts.get(d.id);
    if (draft) {
      $("editor").value = draft[0];
      $("draft").textContent = draft[1];
    } else reset();
  }
  $("status").textContent = d.online
    ? "● " + d.status
    : d.seen
      ? "오프라인"
      : "연결 대기 중";
  $("detail").textContent =
    "적용 파일 v" +
    (d.current || 0) +
    " / 목표 v" +
    d.versions.length +
    " · " +
    (d.seen ? new Date(d.seen).toLocaleTimeString() : "수신 기록 없음");
  const sig = d.id + d.versions.length;
  if (sig === signature) return;
  signature = sig;
  $("history").replaceChildren();
  d.versions.forEach(({ flows, time }, i) => {
    const line = document.createElement("div"),
      b = document.createElement("button");
    line.className = "row";
    b.textContent = "v" + (i + 1) + " 불러오기";
    b.onclick = () => load(flows, "v" + (i + 1) + " 초안");
    line.append(new Date(time).toLocaleString(), b);
    $("history").prepend(line);
  });
}
async function refresh() {
  items = await api("devices");
  $("empty").hidden = !!items.length;
  $("work").hidden = !items.length;
  if (items.length !== $("devices").length) {
    $("devices").replaceChildren(...items.map((d) => new Option(d.name, d.id)));
    $("devices").selectedIndex = items.length - 1;
  }
  render();
}
$("devices").onchange = render;
$("reset").onclick = reset;
$("add").onclick = () => {
  $("register").hidden = false;
  $("token").hidden = true;
  $("modal").showModal();
};
$("close").onclick = () => $("modal").close();
$("modal").onclose = () => {
  $("cmd").value = "";
};
$("register").onsubmit = async (e) => {
  e.preventDefault();
  const { secret } = await api("register", { name: $("name").value });
  $("register").hidden = true;
  $("token").hidden = false;
  $("cmd").value = "DEVICE_TOKEN=" + secret + " npm run agent";
  $("cmd").select();
  await refresh();
};
async function command(action) {
  $("error").textContent = "";
  let flows;
  if (action === "deploy") {
    try {
      flows = JSON.parse($("editor").value);
    } catch {
      return ($("error").textContent = "JSON 문법을 확인하세요.");
    }
    if (!confirm(selected.name + "의 전체 플로우를 교체하고 실행할까요?"))
      return;
  }
  await api("command", { id: selected.id, action, flows });
  await refresh();
  if (flows) reset();
}
$("deploy").onclick = () => command("deploy");
document
  .querySelectorAll("[data-action]")
  .forEach((b) => (b.onclick = () => command(b.dataset.action)));
window.onunhandledrejection = (e) =>
  ($("error").textContent = e.reason.message);
refresh();
setInterval(refresh, 2000);
