import { useId } from 'react'
import { Braces, CodeXml, FileText, Sheet, Text } from 'lucide-react'
import type { ChatExportMediaKind } from '../../../../../shared/chat-export-v2'
import type { Format } from '../../../../../shared/studio'

const colors = {
  coral: ['#ffc6a4', '#ff956f', '#e56d53', '#bc5141'],
  green: ['#9beec6', '#54c99a', '#2ba777', '#22885f'],
  blue: ['#a9dfff', '#70b7fa', '#5491e3', '#487bc5'],
  violet: ['#d9cbff', '#b49cf9', '#9074e4', '#7457c8'],
  yellow: ['#fff6b6', '#ffda6d', '#ffb63c', '#ec9532'],
  white: ['#ffffff', '#fffaf4', '#e1e6ec', '#b6c3d0']
} as const
type Hue = keyof typeof colors

function Dye({ id, hue }: { id: string; hue: Hue }) {
  const [bright, middle, edge] = colors[hue]
  return <radialGradient id={id} cx=".26" cy=".13" r="1.06">
    <stop stopColor={bright}/><stop offset=".54" stopColor={middle}/><stop offset=".98" stopColor={edge}/>
  </radialGradient>
}

export function FormatArt({ format }: { format: Format }) {
  const key = useId()
  const { icon: Icon, hue } = ({
    html: { icon: CodeXml, hue: 'coral' }, xlsx: { icon: Sheet, hue: 'green' },
    txt: { icon: Text, hue: 'blue' }, json: { icon: Braces, hue: 'violet' }
  } as const)[format as 'html' | 'xlsx' | 'txt' | 'json'] || { icon: FileText, hue: 'violet' }
  const paper = 'M10 13Q10 4 19 4h18q3 0 5 2l10 10q2 2 2 5v29q0 9-9 9H19q-9 0-9-9Z'
  return <svg className="format-art" viewBox="4 0 56 66" aria-hidden="true">
    <defs><Dye id={key} hue={hue}/></defs>
    <path d={paper} fill={colors[hue][3]} transform="translate(0 3)"/>
    <path d={paper} fill={`url(#${key})`}/>
    <path d="M38 4.3v10c0 4 2 6 7 6h9" fill="#fff" opacity=".68"/>
    <path d="M38 5v10c0 4 2 6 7 6h8" fill="none" stroke={colors[hue][3]} opacity=".25" strokeWidth="2"/>
    <Icon x={18} y={21} width={28} height={28} stroke="#fff" strokeWidth={2.75} />
  </svg>
}

export function MediaArt({ kind }: { kind: ChatExportMediaKind }) {
  const key = useId()
  const fill = (hue: Hue) => `url(#${key}-${hue})`
  return <svg className="media-art" viewBox="0 0 72 72" aria-hidden="true">
    <defs>{(Object.keys(colors) as Hue[]).map(hue => <Dye key={hue} hue={hue} id={key + '-' + hue}/>)}</defs>
    {kind === 'image' && <g transform="rotate(-6 36 36)">
      <rect x="10" y="13" width="54" height="48" rx="12" fill="#aac7cd"/>
      <rect x="9" y="10" width="54" height="48" rx="12" fill={fill('white')}/>
      <rect x="14" y="15" width="44" height="38" rx="8" fill={fill('blue')}/>
      <circle cx="25" cy="25" r="5.5" fill={fill('yellow')}/>
      <path d="M14 43l11-10q3-2 6 1l9 8 9 11H23q-9 0-9-10" fill="#99e4a4"/>
      <path d="M22 53l18-20c3-3 6-3 9 0l9 10v2q0 8-8 8Z" fill={fill('green')}/>
    </g>}
    {kind === 'voice' && <g transform="rotate(7 36 36)">
      <path d="M36 48v12m-10 1h20M15 31a21 21 0 0 0 42 0" fill="none" stroke="#7a62c4" strokeWidth="6.1" strokeLinecap="round"/>
      <path d="M36 48v10m-10 1h20M15 29a21 21 0 0 0 42 0" fill="none" stroke="#ae98ed" strokeWidth="5.3" strokeLinecap="round"/>
      <rect x="22" y="8" width="28" height="38" rx="14" fill="#8264ce"/>
      <rect x="22" y="5" width="28" height="38" rx="14" fill={fill('violet')}/>
      <path d="M31 17h10m-10 7h10m-10 7h6" stroke="#7653b8" strokeWidth="3.5" opacity=".67" strokeLinecap="round"/>
    </g>}
    {kind === 'video' && <g transform="rotate(-4 36 36)">
      <path d="M41 29 57 18q8-4 8 5v28q0 7-7 4L41 43" fill="#c95b45"/>
      <path d="M43 27 58 16q7-3 7 4v27q0 8-7 4L43 41" fill={fill('coral')}/>
      <rect x="6" y="17" width="44" height="41" rx="12" fill="#c25645"/>
      <rect x="6" y="14" width="44" height="41" rx="12" fill={fill('coral')}/>
      <path d="M22 27q0-3 3-2l13 8q2 1 0 3l-13 8q-3 1-3-2Z" fill="#fff8ea"/>
    </g>}
    {kind === 'emoji' && <g transform="rotate(9 36 36)">
      <circle cx="36" cy="37" r="27" fill="#e8a237"/>
      <circle cx="36" cy="35" r="27" fill={fill('yellow')}/>
      <g fill="#624525"><ellipse cx="26" cy="31" rx="3.2" ry="4.5"/><ellipse cx="46" cy="31" rx="3.2" ry="4.5"/></g>
      <path d="M26 43q10 11 20 0" stroke="#724420" strokeWidth="4" strokeLinecap="round" fill="none"/>
      <g fill="#ff955c" opacity=".8"><ellipse cx="18" cy="40" rx="4" ry="2.8"/><ellipse cx="54" cy="40" rx="4" ry="2.8"/></g>
    </g>}
    {kind === 'file' && <g transform="rotate(5 36 36)">
      <path d="M8 49V21q0-8 8-8h11q4 0 7 4l3 3h18q8 0 8 8v22q0 9-9 9H17q-9 0-9-10" fill="#e7a23f"/>
      <rect x="13" y="22" width="46" height="26" rx="6" fill="#fff7dd"/>
      <rect x="7" y="28" width="58" height="32" rx="9" fill="#e5a037"/>
      <rect x="6" y="25" width="59" height="32" rx="9" fill={fill('yellow')}/>
      <path d="M17 37h15" fill="none" stroke="#fffcdf" strokeWidth="4" strokeLinecap="round"/>
    </g>}
  </svg>
}
