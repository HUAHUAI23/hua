/** 知识库封面。所有尺寸共用同一幅矢量图和书脊。 */
import { useId } from 'react'

const petal = 'M146 186H92a54 54 0 1 1 54-54Z'

const artwork = {
  valley: <><circle cx="204" cy="112" r="44" fill="#e0452c"/><path d="M0 380V270a150 150 0 0 1 300 0v110" fill="#7f9a86"/>
    <path d="M0 380V300Q90 250 155 325Q204 264 300 286V380Z" fill="#24463d"/></>,
  portrait: <><path d="M60 380V300a90 90 0 0 1 180 0v80" fill="#7c2f22"/><circle cx="150" cy="156" r="62" fill="#fbf3ea"/>
    <path d="M84 156a66 66 0 0 1 132 0v-36a66 66 0 0 0-132 0Z" fill="#1f1e1b"/></>,
  flower: <><path d={petal} fill="#f3f1ec"/><path d={petal} transform="rotate(90 150 190)" fill="#e8a33d"/>
    <path d={petal} transform="rotate(180 150 190)" fill="#6f9ac8"/><path d={petal} transform="rotate(270 150 190)" fill="#f3f1ec"/></>,
  arches: <>{[40, 164].map(x => <g key={x} transform={`translate(${x} 0)`}>
    <path d="M0 380V138a48 48 0 0 1 96 0v242" fill="#5a2a1f"/><path d="M18 236V146a30 30 0 0 1 60 0v90" fill="#f4e3b8"/>
    <path d="M44 100h8v140h-8ZM14 176h68v8H14Z" fill="#c9a24b"/></g>)}</>,
  print: <><path d="M60 90H240V270A180 180 0 0 1 60 90" fill="#1f1e1b"/><circle cx="86" cy="244" r="26" fill="#e0452c"/>
    <path d="M60 290h180v16H60Z" fill="#e0452c"/><path d="M60 322h120v16H60Z" fill="#bdb7a8"/></>,
  lens: <><circle cx="150" cy="190" r="112" fill="#b9a5cf"/><circle cx="150" cy="190" r="80" fill="#2a2036"/>
    <path d="M150 190V142A48 48 0 0 1 198 190ZM150 190V238A48 48 0 0 1 102 190Z" fill="#e8a33d"/></>,
  moon: <><circle cx="130" cy="164" r="110" fill="#f7dfac"/><circle cx="180" cy="120" r="88" fill="#224845"/>
    <circle cx="218" cy="270" r="20" fill="#e98964"/></>,
  waves: <>{['#f9efd7', '#577e94', '#233a56'].map((fill, i) => <path key={fill} fill={fill}
    transform={`translate(0 ${i * 96})`} d="M0 135Q65 30 150 112T300 88V380H0Z"/>)}</>,
  sprout: <><path d="M144 380V176H156V380Z" fill="#25392b"/><path d="M150 202V156Q150 48 266 48Q266 202 150 202" fill="#446445"/>
    <path d="M150 286Q30 286 30 148Q150 148 150 286" fill="#90a45e"/></>,
  eclipse: <><circle cx="150" cy="130" r="100" fill="#512d44"/><circle cx="150" cy="250" r="100" fill="#fae6cb"/>
    <path d="M70 190a100 100 0 0 0 160 0a100 100 0 0 0-160 0" fill="#ee794a"/></>,
  stairs: <><circle cx="95" cy="96" r="50" fill="#fcddb1"/><path d="M0 380V306H75V238H150V170H225V102H300V380" fill="#382d49"/></>,
  fan: <><path d="M40 274A220 220 0 0 1 260 54V274" fill="#cf4929"/><path d="M110 274A150 150 0 0 1 260 124V274" fill="#f6bc49"/>
    <path d="M180 274A80 80 0 0 1 260 194V274" fill="#243838"/></>,
}

const backgrounds = {
  valley: '#d9dfd0', portrait: '#e9c9b4', flower: '#1f3a5f', arches: '#c9a24b', print: '#f0ede5', lens: '#4b3b5e',
  moon: '#224845', waves: '#d1e2e4', sprout: '#ede6cb', eclipse: '#d9a5a2', stairs: '#a55951', fan: '#e4dfce',
} satisfies Record<keyof typeof artwork, string>

/** 按选择器顺序排列的内置封面标识。 */
export const knowledgeCovers = Object.keys(artwork) as (keyof typeof artwork)[]

/**
 * @param props - 库的 cover 字段和显示宽度。外部地址不参与加载。
 * @returns 装饰性封面，由旁边的书名提供无障碍名称。
 */
export function KnowledgeCover({ cover, width = '100%' }: { readonly cover: string; readonly width?: number | string }) {
  const id = useId()
  const key = knowledgeCovers.find(item => item === cover) ?? 'valley'
  const custom = /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/u.test(cover)
  return <svg aria-hidden="true" width={width} viewBox="0 0 300 380" style={{ display: 'block' }}>
    <defs><clipPath id={id}><path d="M8 0H278Q300 0 300 22V358Q300 380 278 380H8Q0 380 0 372V8Q0 0 8 0"/></clipPath></defs>
    <g clipPath={`url(#${id})`}>
      <rect width="300" height="380" fill={backgrounds[key]}/>
      {custom ? <image href={cover} width="300" height="380" preserveAspectRatio="xMidYMid slice"/> : artwork[key]}
      <rect width="14" height="380" opacity=".13"/><rect x="14" width="3" height="380" fill="white" opacity=".24"/>
    </g>
  </svg>
}
