import { ClipboardText } from '@phosphor-icons/react/dist/ssr/ClipboardText';
import type { CSSProperties } from 'react';
import { Funnel } from '@phosphor-icons/react/dist/ssr/Funnel';
import { Folder } from '@phosphor-icons/react/dist/ssr/Folder';
import { FolderOpen } from '@phosphor-icons/react/dist/ssr/FolderOpen';
import { UploadSimple } from '@phosphor-icons/react/dist/ssr/UploadSimple';
import { Gear } from '@phosphor-icons/react/dist/ssr/Gear';
import { Desktop } from '@phosphor-icons/react/dist/ssr/Desktop';
import { Sun } from '@phosphor-icons/react/dist/ssr/Sun';
import { Moon } from '@phosphor-icons/react/dist/ssr/Moon';
import { ClosedCaptioning } from '@phosphor-icons/react/dist/ssr/ClosedCaptioning';
import { Info } from '@phosphor-icons/react/dist/ssr/Info';
import { Cpu } from '@phosphor-icons/react/dist/ssr/Cpu';
import { DotsThree } from '@phosphor-icons/react/dist/ssr/DotsThree';
import { FileText } from '@phosphor-icons/react/dist/ssr/FileText';
import { Microphone } from '@phosphor-icons/react/dist/ssr/Microphone';
import { MusicNotes } from '@phosphor-icons/react/dist/ssr/MusicNotes';
import { PencilSimple } from '@phosphor-icons/react/dist/ssr/PencilSimple';
import { Translate } from '@phosphor-icons/react/dist/ssr/Translate';
import { Trash } from '@phosphor-icons/react/dist/ssr/Trash';
import { MagnetStraight } from '@phosphor-icons/react/dist/ssr/MagnetStraight';
import { Crop } from '@phosphor-icons/react/dist/ssr/Crop';
import { CaretUp } from '@phosphor-icons/react/dist/ssr/CaretUp';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr/ArrowLeft';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr/ArrowRight';
import { ArrowsLeftRight } from '@phosphor-icons/react/dist/ssr/ArrowsLeftRight';
import { ArrowUp } from '@phosphor-icons/react/dist/ssr/ArrowUp';
import { ArrowUUpLeft } from '@phosphor-icons/react/dist/ssr/ArrowUUpLeft';
import { ArrowUUpRight } from '@phosphor-icons/react/dist/ssr/ArrowUUpRight';
import { ArrowsClockwise } from '@phosphor-icons/react/dist/ssr/ArrowsClockwise';
import { CaretDown } from '@phosphor-icons/react/dist/ssr/CaretDown';
import { CaretLeft } from '@phosphor-icons/react/dist/ssr/CaretLeft';
import { CaretRight } from '@phosphor-icons/react/dist/ssr/CaretRight';
import { Check } from '@phosphor-icons/react/dist/ssr/Check';
import { Copy } from '@phosphor-icons/react/dist/ssr/Copy';
import { Eye } from '@phosphor-icons/react/dist/ssr/Eye';
import { EyeSlash } from '@phosphor-icons/react/dist/ssr/EyeSlash';
import { Export } from '@phosphor-icons/react/dist/ssr/Export';
import { FastForward } from '@phosphor-icons/react/dist/ssr/FastForward';
import { FilmStrip } from '@phosphor-icons/react/dist/ssr/FilmStrip';
import { GitDiff } from '@phosphor-icons/react/dist/ssr/GitDiff';
import { Image } from '@phosphor-icons/react/dist/ssr/Image';
import { LockSimple } from '@phosphor-icons/react/dist/ssr/LockSimple';
import { LockSimpleOpen } from '@phosphor-icons/react/dist/ssr/LockSimpleOpen';
import { House } from '@phosphor-icons/react/dist/ssr/House';
import { MagnifyingGlass } from '@phosphor-icons/react/dist/ssr/MagnifyingGlass';
import { MagnifyingGlassMinus } from '@phosphor-icons/react/dist/ssr/MagnifyingGlassMinus';
import { MagnifyingGlassPlus } from '@phosphor-icons/react/dist/ssr/MagnifyingGlassPlus';
import { Minus } from '@phosphor-icons/react/dist/ssr/Minus';
import { Pause } from '@phosphor-icons/react/dist/ssr/Pause';
import { Paperclip } from '@phosphor-icons/react/dist/ssr/Paperclip';
import { PencilSimpleLine } from '@phosphor-icons/react/dist/ssr/PencilSimpleLine';
import { Play } from '@phosphor-icons/react/dist/ssr/Play';
import { PlugsConnected } from '@phosphor-icons/react/dist/ssr/PlugsConnected';
import { Plus } from '@phosphor-icons/react/dist/ssr/Plus';
import { Rows } from '@phosphor-icons/react/dist/ssr/Rows';
import { Rewind } from '@phosphor-icons/react/dist/ssr/Rewind';
import { Scissors } from '@phosphor-icons/react/dist/ssr/Scissors';
import { SidebarSimple } from '@phosphor-icons/react/dist/ssr/SidebarSimple';
import { SkipBack } from '@phosphor-icons/react/dist/ssr/SkipBack';
import { SkipForward } from '@phosphor-icons/react/dist/ssr/SkipForward';
import { SlidersHorizontal } from '@phosphor-icons/react/dist/ssr/SlidersHorizontal';
import { SpeakerHigh } from '@phosphor-icons/react/dist/ssr/SpeakerHigh';
import { SpeakerSlash } from '@phosphor-icons/react/dist/ssr/SpeakerSlash';
import { SquaresFour } from '@phosphor-icons/react/dist/ssr/SquaresFour';
import { Star } from '@phosphor-icons/react/dist/ssr/Star';
import { Stop } from '@phosphor-icons/react/dist/ssr/Stop';
import { TerminalWindow } from '@phosphor-icons/react/dist/ssr/TerminalWindow';
import { TextT } from '@phosphor-icons/react/dist/ssr/TextT';
import { Warning } from '@phosphor-icons/react/dist/ssr/Warning';
import { X } from '@phosphor-icons/react/dist/ssr/X';
import { Waveform } from '@phosphor-icons/react/dist/ssr/Waveform';

/**
 * One line style for the whole set. Phosphor's filled glyphs turned to blobs at 11–16 px
 * (film strip, magnifier, export box), so every icon uses the bold line weight.
 */
const ICON_WEIGHT = 'bold';

/** Playback transport glyphs are simple solid shapes, so they stay legible filled. */
const TRANSPORT_ICON_WEIGHT = 'fill';

export function SystemThemeIcon({ size = 16 }: IconProps) {
  return <Desktop size={size} weight={ICON_WEIGHT} aria-hidden="true" />;
}

export function LightThemeIcon({ size = 16 }: IconProps) {
  return <Sun size={size} weight={ICON_WEIGHT} aria-hidden="true" />;
}

export function DarkThemeIcon({ size = 16 }: IconProps) {
  return <Moon size={size} weight={ICON_WEIGHT} aria-hidden="true" />;
}

export interface IconProps {
  readonly size?: number | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}

/** Official Kator brand symbol (assets/brand/symbol.svg). */
export function KatorMark({ size = 18, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <g transform="translate(-252 -252)">
        <path
          fill="var(--kator-mark-k)"
          d="M354 387 H420 V467 L500 387 H588 L465 512 L588 637 H499 L420 558 V637 H354 Z"
        />
        <path
          fill="var(--kator-mark-chevron)"
          d="M625 387 H670 V433 L592 512 L670 591 V637 H625 L503 512 Z"
        />
      </g>
    </svg>
  );
}

export function PanelLeftIcon({ size = 16, className, style }: IconProps) {
  return (
    <SidebarSimple
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PanelRightIcon({ size = 16, className, style }: IconProps) {
  return (
    <SidebarSimple
      size={size}
      weight={ICON_WEIGHT}
      mirrored
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ChevronLeftIcon({ size = 16, className, style }: IconProps) {
  return (
    <CaretLeft
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ChevronRightIcon({ size = 16, className, style }: IconProps) {
  return (
    <CaretRight
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ChevronDownIcon({ size = 16, className, style }: IconProps) {
  return (
    <CaretDown
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function CheckIcon({ size = 16, className, style }: IconProps) {
  return (
    <Check
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function LayoutGridIcon({ size = 16, className, style }: IconProps) {
  return (
    <SquaresFour
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ListIcon({ size = 16, className, style }: IconProps) {
  return (
    <Rows size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function SearchIcon({ size = 16, className, style }: IconProps) {
  return (
    <MagnifyingGlass
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function DownloadIcon({ size = 16, className, style }: IconProps) {
  return (
    <Export
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function SkipBackIcon({ size = 16, className, style }: IconProps) {
  return (
    <SkipBack
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function StepBackIcon({ size = 16, className, style }: IconProps) {
  return (
    <Rewind
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PlayIcon({ size = 16, className, style }: IconProps) {
  return (
    <Play
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PauseIcon({ size = 16, className, style }: IconProps) {
  return (
    <Pause
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function StepForwardIcon({ size = 16, className, style }: IconProps) {
  return (
    <FastForward
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function SkipForwardIcon({ size = 16, className, style }: IconProps) {
  return (
    <SkipForward
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ZoomOutIcon({ size = 16, className, style }: IconProps) {
  return (
    <MagnifyingGlassMinus
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ScissorsIcon({ size = 16, className, style }: IconProps) {
  return (
    <Scissors
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ZoomInIcon({ size = 16, className, style }: IconProps) {
  return (
    <MagnifyingGlassPlus
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function LockIcon({ size = 16, className, style }: IconProps) {
  return (
    <LockSimple
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function UnlockIcon({ size = 16, className, style }: IconProps) {
  return (
    <LockSimpleOpen
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function EyeIcon({ size = 16, className, style }: IconProps) {
  return (
    <Eye size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function EyeOffIcon({ size = 16, className, style }: IconProps) {
  return (
    <EyeSlash
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function VolumeIcon({ size = 16, className, style }: IconProps) {
  return (
    <SpeakerHigh
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function VolumeXIcon({ size = 16, className, style }: IconProps) {
  return (
    <SpeakerSlash
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlertTriangleIcon({ size = 16, className, style }: IconProps) {
  return (
    <Warning
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FilmIcon({ size = 16, className, style }: IconProps) {
  return (
    <FilmStrip
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AudioWaveformIcon({ size = 16, className, style }: IconProps) {
  return (
    <Waveform
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ImageIcon({ size = 16, className, style }: IconProps) {
  return (
    <Image
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function SlidersIcon({ size = 16, className, style }: IconProps) {
  return (
    <SlidersHorizontal
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

/** Claude mark from simple-icons 16.39.0, CC0-1.0 (see THIRD_PARTY_NOTICES.md). */
const CLAUDE_MARK_PATH =
  'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z';

/** OpenAI mark from simple-icons 13.21.0, CC0-1.0 (see THIRD_PARTY_NOTICES.md). */
const OPENAI_MARK_PATH =
  'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z';

/** The mark of an agent provider, so a model can be told apart from the same name elsewhere. */
export function ProviderIcon({
  provider,
  size = 16,
  className,
}: IconProps & { readonly provider: string }) {
  if (provider === 'claude') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        className={['kator-provider-icon--claude', className].filter(Boolean).join(' ')}
        aria-hidden="true"
      >
        <path d={CLAUDE_MARK_PATH} />
      </svg>
    );
  }
  if (provider === 'codex') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        className={className}
        aria-hidden="true"
      >
        <path d={OPENAI_MARK_PATH} />
      </svg>
    );
  }
  return (
    <TerminalWindow size={size} weight={ICON_WEIGHT} className={className} aria-hidden="true" />
  );
}

export function PaperclipIcon({ size = 16, className, style }: IconProps) {
  return (
    <Paperclip
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function TerminalIcon({ size = 16, className, style }: IconProps) {
  return (
    <TerminalWindow
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PlugsConnectedIcon({ size = 16, className, style }: IconProps) {
  return (
    <PlugsConnected
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function GitCompareIcon({ size = 16, className, style }: IconProps) {
  return (
    <GitDiff
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function UndoIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowUUpLeft
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function RedoIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowUUpRight
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function RefreshIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowsClockwise
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ArrowUpIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowUp
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

/** New chat. Phosphor's filled Plus is a boxed square, which read as a disabled checkbox. */
export function NewChatIcon({ size = 16, className, style }: IconProps) {
  return (
    <PencilSimpleLine
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PasteIcon({ size = 16, className, style }: IconProps) {
  return (
    <ClipboardText
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}
export function CopyIcon({ size = 16, className, style }: IconProps) {
  return (
    <Copy size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function StopIcon({ size = 16, className, style }: IconProps) {
  return (
    <Stop
      size={size}
      weight={TRANSPORT_ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ArrowRightIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowRight
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PlusIcon({ size = 16, className, style }: IconProps) {
  return (
    <Plus size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function MinusIcon({ size = 16, className, style }: IconProps) {
  return (
    <Minus
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function TextTIcon({ size = 16, className, style }: IconProps) {
  return (
    <TextT
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function CloseIcon({ size = 16, className, style }: IconProps) {
  return (
    <X size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

/** Window caption glyphs on a 16x16 grid with generous padding so they never clip. */
export function MinimizeWindowIcon({ size = 16, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path fill="currentColor" d="M2.5 7.5h11v1.25h-11z" />
    </svg>
  );
}

export function MaximizeWindowIcon({ size = 16, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M2.5 2.5h11v11h-11v-11zm1.25 1.25v8.5h8.5v-8.5h-8.5z"
      />
    </svg>
  );
}

export function RestoreWindowIcon({ size = 16, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M5 2.5h8.5V11h-1.25V3.75H5V2.5zM2.5 5H11v8.5H2.5V5zm1.25 1.25v6h6v-6h-6z"
      />
    </svg>
  );
}

export function CloseWindowIcon({ size = 16, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

export function ArrowLeftIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowLeft
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function HomeIcon({ size = 16, className, style }: IconProps) {
  return (
    <House
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FolderIcon({ size = 16, className, style }: IconProps) {
  return (
    <Folder
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FolderOpenIcon({ size = 16, className, style }: IconProps) {
  return (
    <FolderOpen
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function UploadIcon({ size = 16, className, style }: IconProps) {
  return (
    <UploadSimple
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function CaptionsIcon({ size = 16, className, style }: IconProps) {
  return (
    <ClosedCaptioning
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FileTextIcon({ size = 16, className, style }: IconProps) {
  return (
    <FileText
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function TrashIcon({ size = 16, className, style }: IconProps) {
  return (
    <Trash
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function MagnetIcon({ size = 16, className, style }: IconProps) {
  return (
    <MagnetStraight
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function CropIcon({ size = 16, className, style }: IconProps) {
  return (
    <Crop size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function CaretUpIcon({ size = 16, className, style }: IconProps) {
  return (
    <CaretUp
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function GearIcon({ size = 16, className, style }: IconProps) {
  return (
    <Gear size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function InfoIcon({ size = 16, className, style }: IconProps) {
  return (
    <Info size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function CpuIcon({ size = 16, className, style }: IconProps) {
  return (
    <Cpu size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function MicrophoneIcon({ size = 16, className, style }: IconProps) {
  return (
    <Microphone
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function PencilIcon({ size = 16, className, style }: IconProps) {
  return (
    <PencilSimple
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function TranslateIcon({ size = 16, className, style }: IconProps) {
  return (
    <Translate
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function DotsThreeIcon({ size = 16, className, style }: IconProps) {
  return (
    <DotsThree
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FunnelIcon({ size = 16, className, style }: IconProps) {
  return (
    <Funnel
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function MusicIcon({ size = 16, className, style }: IconProps) {
  return (
    <MusicNotes
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function TransitionsIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowsLeftRight
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function StarIcon({ size = 16, className, style }: IconProps) {
  return (
    <Star size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function StarFilledIcon({ size = 16, className, style }: IconProps) {
  return <Star size={size} weight="fill" className={className} style={style} aria-hidden="true" />;
}
