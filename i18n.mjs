import i18next from "i18next";
import {initReactI18next} from "react-i18next";
import english from "./locales/en.json";

const key="flow-language";
let language="ko";
try { if(localStorage.getItem(key)==="en")language="en"; } catch {}
export const i18n=i18next.createInstance();
i18n.use(initReactI18next).init({
  resources:{ko:{translation:{}},en:{translation:english}},
  lng:language,supportedLngs:["ko","en"],fallbackLng:false,
  keySeparator:false,nsSeparator:false,initAsync:false,
  interpolation:{escapeValue:false},returnEmptyString:true,
});
function apply(code){
  document.documentElement.lang=code;
  document.title=code==="en"?"Flow Platform · Device Management":"Flow Platform · 장치 관리";
}
apply(language);
i18n.on("languageChanged",apply);
export function setLanguage(code){
  if(code!=="ko"&&code!=="en")return;
  try {localStorage.setItem(key,code);} catch {}
  return i18n.changeLanguage(code);
}
export const locale=()=>i18n.language==="en"?"en-US":"ko-KR";

// Only translate UI labels and system messages. Names, payloads and logs stay untouched.
export function tr(text){
  if(i18n.language!=="en"||typeof text!=="string"||!/[가-힣]/.test(text))return text;
  const core=text.trim();
  const id=core.replace(/\s+/g," ");
  if(!Object.hasOwn(english,id)){
    // Agent failure messages can contain a version prefix and several diagnostic fields.
    const recovery=id.match(/^오프라인 복구 (v[0-9]+)$/);
    if(recovery)return tr("오프라인 복구")+" "+recovery[1];
    const prefix=id.match(/^(로컬 복구 실패|상태 저장 실패|중지 상태 저장 실패|복구 상태 읽기 실패|필수 노드 누락)(: | · )(.+)$/);
    if(prefix)return tr(prefix[1])+prefix[2]+prefix[3];
    if(/^v\d+ (패키지 준비 실패|실행 실패|복원 완료)/.test(id)){
      return text.split(" · ").map(part=>{
        const match=part.match(/^(v\d+ )(.+)$/);
        return match?match[1]+tr(match[2]):tr(part);
      }).join(" · ");
    }
    return text;
  }
  return text.replace(core,()=>i18n.t(id,{skipInterpolation:true}));
}
