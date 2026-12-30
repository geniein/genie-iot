import { tr } from "./i18n.mjs";
import React, { useState } from "react";
import { useAsk } from "./dialogs";
export function ConfigFiles({ d, config, busy, run }) {
  const ask = useAsk(),
    [error, setError] = useState("");
  const expected = config?.digest || "";
  const synced = d.online && expected === d.configDigest;
  const send = (action, name, file, cb) =>
    run("managed-config", { id: d.id, action, name, file, expected }, cb);
  const upload = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    setError("");
    try {
      if (f.size > 16384) throw Error();
      const body = JSON.parse(await f.text());
      if (!body || Array.isArray(body) || typeof body !== "object")
        throw Error();
      if (
        await ask(
          f.name + tr(" 저장"),
          tr("장치의 관리 설정에 반영합니다. 같은 이름은 덮어씁니다. 암호나 인증 정보를 포함하지 마세요."),
          tr("저장"),
          true,
        )
      )
        send("upload", f.name, body);
    } catch {
      setError(tr("16 KiB 이하의 JSON 객체 파일을 선택하세요."));
    }
  };
  function download(name) {
    send("download", name, null, ({ file }) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }),
      );
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }
  return (
    <article className="pane">
      <div className="row">
        <h2>{tr("장치 설정 파일")}</h2>
        <strong>
          {!d.online
            ? tr("오프라인")
            : d.configError
              ? tr("저장 실패")
              : synced
                ? tr("동기화 완료")
                : tr("반영 대기")}
        </strong>
      </div>
      <p>{tr("Agent 전용 JSON 설정 · 최대 8개, 합계 16 KiB. Node-RED에 자동 적용되지 않습니다.")}</p>
      <input
        type="file"
        accept=".json"
        aria-label={tr("장치 설정 업로드")}
        disabled={busy || !d.online}
        onChange={upload}
      />
      {error && <p role="alert">{tr(error)}</p>}
      {config?.names.map((name) => (
        <div className="row" key={name}>
          <b>{name}</b>
          <button disabled={busy || !synced} onClick={() => download(name)}>{tr("다운로드")}</button>
          <button
            disabled={busy || !d.online}
            onClick={async () => {
              if (
                await ask(
                  name + tr(" 삭제"),
                  tr("장치와 플랫폼에서 이 설정을 삭제합니다."),
                  tr("삭제"),
                  true,
                )
              )
                send("remove", name);
            }}
          >{tr("삭제")}</button>
        </div>
      ))}
    </article>
  );
}
