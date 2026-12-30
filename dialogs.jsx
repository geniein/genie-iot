import { tr } from "./i18n.mjs";
import React, {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { X, TriangleAlert, ArrowUpFromLine, CircleHelp } from "lucide-react";

const ActionContext = createContext(null);
export const useAsk = () => useContext(ActionContext);

export function ActionProvider({ children }) {
  const [request, setRequest] = useState(null);
  const pending = useRef(null);
  const ask = React.useCallback(
    (
      title,
      message,
      label,
      danger = false,
      details = [],
      requiredName,
      content,
    ) =>
      new Promise((resolve) => {
        if (pending.current) return resolve(false);
        pending.current = resolve;
        setRequest({
          title,
          message,
          label,
          danger,
          details,
          requiredName,
          content,
        });
      }),
    [],
  );
  function finish(result) {
    const resolve = pending.current;
    pending.current = null;
    setRequest(null);
    resolve?.(result);
  }
  return (
    <ActionContext.Provider value={ask}>
      {children}
      {request && <ActionDialog {...request} finish={finish} />}
    </ActionContext.Provider>
  );
}

function ActionDialog({
  title,
  message,
  label,
  danger,
  details,
  requiredName,
  content,
  finish,
}) {
  const ref = useRef(null);
  const [name, setName] = useState("");
  const valid = requiredName === undefined || name === requiredName;
  const Icon = danger
    ? TriangleAlert
    : title.includes("배포")
      ? ArrowUpFromLine
      : CircleHelp;
  useLayoutEffect(() => {
    const el = ref.current;
    el.showModal();
    el.querySelector("input, [data-cancel]").focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={
        "action-dialog" +
        (content ? " with-review" : "") +
        (danger ? " destructive" : "")
      }
      role="alertdialog"
      aria-labelledby="action-title"
      aria-describedby="action-message"
      onCancel={(e) => {
        e.preventDefault();
        finish(false);
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) finish(false);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) finish(true);
        }}
      >
        <div className="action-head">
          <span>
            <Icon size={21} />
          </span>
          <h2 id="action-title">{tr(title)}</h2>
          <button type="button" aria-label={tr("닫기")} onClick={() => finish(false)}>
            <X size={18} />
          </button>
        </div>
        <p id="action-message">{tr(message)}</p>
        {details.length > 0 && (
          <dl>
            {details.map(([key, value]) => (
              <div key={key}>
                <dt>{tr(key)}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {content}
        {requiredName !== undefined && (
          <label>{tr("장치 이름 ")}<strong>{requiredName}</strong>{tr("을 그대로 입력하세요.")}<input
              autoComplete="off"
              spellCheck={false}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        <div className="action-buttons">
          <button type="button" data-cancel onClick={() => finish(false)}>{tr("취소")}</button>
          <button data-confirm type="submit" disabled={!valid}>
            {tr(label)}
          </button>
        </div>
      </form>
    </dialog>
  );
}
