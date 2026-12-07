/*! Hoko — compiled output; the source is not public. Elastic License 2.0, see LICENSE at the repository root. Built on Vela (@luxalgo/vela, Apache-2.0): see apps/web/public/licenses/vela/. */
import{BRAND as p}from"@/lib/product-brand";const u="hoko-vela-watermark",i="hoko-watermark",m="hoko-watermark-brand",d="hoko-watermark-symbol",l="hoko-watermark-demo";export const SYMBOL_WATERMARK_ATTR="data-symbol-watermark";const f="data-long",w=6;export const DEMO_WATERMARK_ATTR="data-demo-watermark",WATERMARK_BRAND=p.shortName,REPLAY_WATERMARK_SETTING="watermark.replay";const A="vela-watermark-replay",y=`
.vela-watermark.${i} { opacity: 1; }
.vela-watermark.${i} > :not(.${m}) { opacity: 0.05; }
.vela-watermark > .${m} {
  opacity: 0.12;
  font-size: max(12px, 0.6em);
  font-weight: 700;
  letter-spacing: 0.12em;
  margin-top: 0.3em;
}
.vela-watermark.${i} > .${A} {
  opacity: 0.18;
  font-size: max(14px, 0.9em);
  margin-top: 0.15em;
}
.vela-watermark.${i} > .${l} {
  display: none;
  opacity: 0.14;
  color: var(--warning);
  font-size: max(28px, 2em);
  font-weight: 700;
  letter-spacing: 0.08em;
  line-height: 1.1;
  margin-bottom: 0.1em;
}
[${DEMO_WATERMARK_ATTR}='on'] .vela-watermark.${i} > .${l} {
  display: block;
}
.vela-watermark.${i} > .${l}[${f}] {
  font-size: max(20px, 1.3em);
}
[${SYMBOL_WATERMARK_ATTR}='off'] .vela-watermark > .${d} {
  visibility: hidden;
  height: 0;
}
[${SYMBOL_WATERMARK_ATTR}='off'] .vela-watermark > .${m} {
  margin-top: 0;
}
`;function b(t){if(t.getElementById(u))return;const e=t.createElement("style");e.id=u;e.textContent=y;t.head.appendChild(e)}export function watermarkText(t,e){if(e&&t.startsWith(`${e} · `))return t;const o=/^([A-Z0-9]+)-([A-Z0-9]+)-PERP( · .*)?$/.exec(t),r=o?`${o[1]}${o[2]}${o[3]??""}`:t;return e?`${e} · ${r}`:r}export function mountWatermarkBrand(t,e,o,r){const n=t.querySelector(".vela-watermark"),s=n?.firstElementChild;if(!n||!s)return!1;b(t.ownerDocument);n.classList.add(i);s.classList.add(d);const c=()=>{const a=s.textContent??"",k=watermarkText(a,o);if(k===a)return;s.textContent=k;e?.()};c();new MutationObserver(c).observe(s,{childList:!0,characterData:!0,subtree:!0});if(!n.querySelector(`.${m}`)){const a=t.ownerDocument.createElement("span");a.className=m;a.textContent=WATERMARK_BRAND;n.appendChild(a)}if(r&&!n.querySelector(`.${l}`)){const a=t.ownerDocument.createElement("span");a.className=l;a.textContent=r;if(r.length>w)a.setAttribute(f,"");n.insertBefore(a,s)}return!0}export function chartMarkLine(t,e=p,o=!0){return e.chartMark?{text:e.chartMark,on:o}:{text:"shell-demo",on:t}}export function setDemoWatermark(t,e){if(e)t.setAttribute(DEMO_WATERMARK_ATTR,"on");else t.removeAttribute(DEMO_WATERMARK_ATTR)}export function setSymbolWatermark(t,e){if(e)t.removeAttribute(SYMBOL_WATERMARK_ATTR);else t.setAttribute(SYMBOL_WATERMARK_ATTR,"off")}export function bindSymbolWatermark(t,e,o){t.setWatermarkVisible=(r)=>o(r);return(r)=>{setSymbolWatermark(e,r);t.watermarkOn=r}}