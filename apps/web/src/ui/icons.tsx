import { ClipboardText } from '@phosphor-icons/react/dist/ssr/ClipboardText';
import { useId, type CSSProperties } from 'react';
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
import { AlignLeft } from '@phosphor-icons/react/dist/ssr/AlignLeft';
import { AlignCenterHorizontal } from '@phosphor-icons/react/dist/ssr/AlignCenterHorizontal';
import { AlignRight } from '@phosphor-icons/react/dist/ssr/AlignRight';
import { AlignTop } from '@phosphor-icons/react/dist/ssr/AlignTop';
import { AlignCenterVertical } from '@phosphor-icons/react/dist/ssr/AlignCenterVertical';
import { AlignBottom } from '@phosphor-icons/react/dist/ssr/AlignBottom';
import { ArrowClockwise } from '@phosphor-icons/react/dist/ssr/ArrowClockwise';
import { ClockCounterClockwise } from '@phosphor-icons/react/dist/ssr/ClockCounterClockwise';
import { Flag } from '@phosphor-icons/react/dist/ssr/Flag';
import { Keyboard } from '@phosphor-icons/react/dist/ssr/Keyboard';
import { FlipHorizontal } from '@phosphor-icons/react/dist/ssr/FlipHorizontal';
import { FlipVertical } from '@phosphor-icons/react/dist/ssr/FlipVertical';
import { ArrowLineLeft } from '@phosphor-icons/react/dist/ssr/ArrowLineLeft';
import { ArrowsOutCardinal } from '@phosphor-icons/react/dist/ssr/ArrowsOutCardinal';
import { ArrowsOutLineHorizontal } from '@phosphor-icons/react/dist/ssr/ArrowsOutLineHorizontal';
import { ArrowsInLineHorizontal } from '@phosphor-icons/react/dist/ssr/ArrowsInLineHorizontal';
import { LinkSimple } from '@phosphor-icons/react/dist/ssr/LinkSimple';
import { LinkSimpleBreak } from '@phosphor-icons/react/dist/ssr/LinkSimpleBreak';
import { Cpu } from '@phosphor-icons/react/dist/ssr/Cpu';
import { DotsThree } from '@phosphor-icons/react/dist/ssr/DotsThree';
import { FileText } from '@phosphor-icons/react/dist/ssr/FileText';
import { GraphicsCard } from '@phosphor-icons/react/dist/ssr/GraphicsCard';
import { HardDrive } from '@phosphor-icons/react/dist/ssr/HardDrive';
import { Memory } from '@phosphor-icons/react/dist/ssr/Memory';
import { Lightning } from '@phosphor-icons/react/dist/ssr/Lightning';
import { Users } from '@phosphor-icons/react/dist/ssr/Users';
import { UserSound } from '@phosphor-icons/react/dist/ssr/UserSound';
import { Microphone } from '@phosphor-icons/react/dist/ssr/Microphone';
import { MusicNotes } from '@phosphor-icons/react/dist/ssr/MusicNotes';
import { PencilSimple } from '@phosphor-icons/react/dist/ssr/PencilSimple';
import { ShieldSlash } from '@phosphor-icons/react/dist/ssr/ShieldSlash';
import { Brain } from '@phosphor-icons/react/dist/ssr/Brain';
import { Translate } from '@phosphor-icons/react/dist/ssr/Translate';
import { Trash } from '@phosphor-icons/react/dist/ssr/Trash';
import { MagnetStraight } from '@phosphor-icons/react/dist/ssr/MagnetStraight';
import { Crop } from '@phosphor-icons/react/dist/ssr/Crop';
import { CaretUp } from '@phosphor-icons/react/dist/ssr/CaretUp';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr/ArrowLeft';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr/ArrowRight';
import { ArrowsLeftRight } from '@phosphor-icons/react/dist/ssr/ArrowsLeftRight';
import { ArrowUpRight } from '@phosphor-icons/react/dist/ssr/ArrowUpRight';
import { Atom } from '@phosphor-icons/react/dist/ssr/Atom';
import { Circle } from '@phosphor-icons/react/dist/ssr/Circle';
import { Cube } from '@phosphor-icons/react/dist/ssr/Cube';
import { MonitorPlay } from '@phosphor-icons/react/dist/ssr/MonitorPlay';
import { LineSegment } from '@phosphor-icons/react/dist/ssr/LineSegment';
import { Rectangle } from '@phosphor-icons/react/dist/ssr/Rectangle';
import { Shapes } from '@phosphor-icons/react/dist/ssr/Shapes';
import { Stack } from '@phosphor-icons/react/dist/ssr/Stack';
import { ArrowUp } from '@phosphor-icons/react/dist/ssr/ArrowUp';
import { ArrowDown } from '@phosphor-icons/react/dist/ssr/ArrowDown';
import { ArrowUUpLeft } from '@phosphor-icons/react/dist/ssr/ArrowUUpLeft';
import { ArrowUUpRight } from '@phosphor-icons/react/dist/ssr/ArrowUUpRight';
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/ssr/ArrowCounterClockwise';
import { CaretDown } from '@phosphor-icons/react/dist/ssr/CaretDown';
import { Diamond } from '@phosphor-icons/react/dist/ssr/Diamond';
import { CaretLeft } from '@phosphor-icons/react/dist/ssr/CaretLeft';
import { CaretRight } from '@phosphor-icons/react/dist/ssr/CaretRight';
import { Check } from '@phosphor-icons/react/dist/ssr/Check';
import { Copy } from '@phosphor-icons/react/dist/ssr/Copy';
import { DownloadSimple } from '@phosphor-icons/react/dist/ssr/DownloadSimple';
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

/**
 * One icon scale: 12 dense glyphs, 16 default, 20 emphasis, 24 large and brand marks,
 * 32/48 empty-state illustrations. Icon callers pass a value from this list only.
 */
export const ICON_SIZES = [12, 16, 20, 24, 32, 48] as const;
export type IconSize = (typeof ICON_SIZES)[number];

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
  readonly size?: IconSize | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}

/** Official Kator brand symbol (assets/brand/symbol.svg). */
export function KatorMark({ size = 20, className, style }: IconProps) {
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

/** A keyframe: an outline where one can be added, solid where there is one. */
export function KeyframeIcon({
  size = 16,
  className,
  style,
  filled = false,
}: IconProps & { readonly filled?: boolean }) {
  return (
    <Diamond
      size={size}
      weight={filled ? 'fill' : ICON_WEIGHT}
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

/** Fetching something to this computer; `DownloadIcon` is the export glyph. */
export function DownloadSimpleIcon({ size = 16, className, style }: IconProps) {
  return (
    <DownloadSimple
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

const OPENCODE_INNER_PATH = 'M320 224V352H192V224H320Z';
const OPENCODE_OUTER_PATH = 'M384 416H128V96H384V416ZM320 160H192V352H320V160Z';
const ANTIGRAVITY_MARK_PATH =
  'M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z';

function AntigravityColorMark({
  size,
  className,
}: {
  readonly size: IconSize;
  readonly className?: string | undefined;
}) {
  const uid = useId().replace(/:/g, '');
  const m = `ag_m_${uid}`;
  const f = (n: number) => `ag_f${n}_${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="12 16 88 82"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path d={ANTIGRAVITY_MARK_PATH} fill="#3186FF" />
      <mask
        id={m}
        style={{ maskType: 'alpha' }}
        maskUnits="userSpaceOnUse"
        x="13"
        y="18"
        width="85"
        height="78"
      >
        <path d={ANTIGRAVITY_MARK_PATH} fill="white" />
      </mask>
      <g mask={`url(#${m})`}>
        <g filter={`url(#${f(0)})`}>
          <ellipse
            cx="22.7873"
            cy="26.8098"
            rx="22.7873"
            ry="26.8098"
            transform="matrix(-0.112784 0.99362 -0.99362 -0.112781 66.2473 -15.5344)"
            fill="#FFE432"
          />
        </g>
        <g filter={`url(#${f(1)})`}>
          <ellipse
            cx="96.491"
            cy="35.1231"
            rx="29.5007"
            ry="30.1492"
            transform="rotate(76.9243 96.491 35.1231)"
            fill="#FC413D"
          />
        </g>
        <g filter={`url(#${f(2)})`}>
          <ellipse
            cx="9.02988"
            cy="41.6647"
            rx="30.832"
            ry="39.9417"
            transform="rotate(74.1257 9.02988 41.6647)"
            fill="#00B95C"
          />
        </g>
        <g filter={`url(#${f(3)})`}>
          <ellipse
            cx="11.2212"
            cy="42.8915"
            rx="30.22"
            ry="33.2695"
            transform="rotate(45.6065 11.2212 42.8915)"
            fill="#00B95C"
          />
        </g>
        <g filter={`url(#${f(4)})`}>
          <ellipse
            cx="75.7546"
            cy="104.822"
            rx="29.0177"
            ry="27.943"
            transform="rotate(76.9243 75.7546 104.822)"
            fill="#3186FF"
          />
        </g>
        <g filter={`url(#${f(5)})`}>
          <ellipse
            cx="33.5661"
            cy="35.4043"
            rx="33.5661"
            ry="35.4043"
            transform="matrix(-0.409539 0.912293 -0.912294 -0.409537 101.25 -15.1674)"
            fill="#FBBC04"
          />
        </g>
        <g filter={`url(#${f(6)})`}>
          <path
            d="M2.56802 149.695C-15.8116 142.48 15.5987 83.1163 23.4093 63.2203C31.22 43.3244 52.4514 33.0447 70.831 40.26C89.2107 47.4753 110.996 87.2162 103.185 107.112C95.3742 127.008 20.9477 156.91 2.56802 149.695Z"
            fill="#3186FF"
          />
        </g>
        <g filter={`url(#${f(7)})`}>
          <path
            d="M113.934 75.8079C109.013 81.5509 96.1724 78.6224 85.253 69.2667C74.3335 59.911 69.4704 47.6711 74.391 41.928C79.3116 36.185 92.1525 39.1136 103.072 48.4692C113.991 57.8249 118.855 70.0648 113.934 75.8079Z"
            fill="#749BFF"
          />
        </g>
        <g filter={`url(#${f(8)})`}>
          <ellipse
            cx="92.611"
            cy="23.7962"
            rx="44.2411"
            ry="27.5016"
            transform="rotate(34.0763 92.611 23.7962)"
            fill="#FC413D"
          />
        </g>
        <g filter={`url(#${f(9)})`}>
          <ellipse
            cx="23.4949"
            cy="29.5887"
            rx="23.7071"
            ry="13.7869"
            transform="rotate(112.516 23.4949 29.5887)"
            fill="#FFEE48"
          />
        </g>
      </g>
      <defs>
        <filter
          id={f(0)}
          x="2.49348"
          y="-26.5423"
          width="69.0899"
          height="61.2525"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="3.89034" />
        </filter>
        <filter
          id={f(1)}
          x="28.7524"
          y="-32.0333"
          width="135.477"
          height="134.313"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="18.8078" />
        </filter>
        <filter
          id={f(2)}
          x="-62.2884"
          y="-21.9253"
          width="142.637"
          height="127.18"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="15.9884" />
        </filter>
        <filter
          id={f(3)}
          x="-52.5697"
          y="-20.8346"
          width="127.582"
          height="127.452"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="15.9884" />
        </filter>
        <filter
          id={f(4)}
          x="17.3619"
          y="45.4646"
          width="116.786"
          height="118.715"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="15.1937" />
        </filter>
        <filter
          id={f(5)}
          x="-7.44765"
          y="-60.4737"
          width="125.303"
          height="122.858"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="13.7698" />
        </filter>
        <filter
          id={f(6)}
          x="-27.7086"
          y="13.3597"
          width="157.119"
          height="162.029"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="12.297" />
        </filter>
        <filter
          id={f(7)}
          x="50.4638"
          y="16.981"
          width="87.3973"
          height="83.7738"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="11.0036" />
        </filter>
        <filter
          id={f(8)}
          x="34.2604"
          y="-28.457"
          width="116.701"
          height="104.506"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="9.29385" />
        </filter>
        <filter
          id={f(9)}
          x="-15.1522"
          y="-15.9493"
          width="77.2941"
          height="91.076"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="11.5027" />
        </filter>
      </defs>
    </svg>
  );
}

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
  if (provider === 'opencode') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="96 64 320 384"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <path d={OPENCODE_INNER_PATH} fill="#5A5858" />
        <path fillRule="evenodd" clipRule="evenodd" d={OPENCODE_OUTER_PATH} fill="currentColor" />
      </svg>
    );
  }
  if (provider === 'antigravity') {
    return <AntigravityColorMark size={size} className={className} />;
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
    <ArrowClockwise
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ResetIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowCounterClockwise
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

export function ArrowDownIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowDown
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

export function GraphicsCardIcon({ size = 16, className, style }: IconProps) {
  return (
    <GraphicsCard
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function HardDriveIcon({ size = 16, className, style }: IconProps) {
  return (
    <HardDrive
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function MemoryIcon({ size = 16, className, style }: IconProps) {
  return (
    <Memory
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function LightningIcon({ size = 16, className, style }: IconProps) {
  return (
    <Lightning
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function UsersIcon({ size = 16, className, style }: IconProps) {
  return (
    <Users
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function UserSoundIcon({ size = 16, className, style }: IconProps) {
  return (
    <UserSound
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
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

export function ShieldSlashIcon({ size = 16, className, style }: IconProps) {
  return (
    <ShieldSlash
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function BrainIcon({ size = 16, className, style }: IconProps) {
  return (
    <Brain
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

export function ShapesIcon({ size = 16, className, style }: IconProps) {
  return (
    <Shapes
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function StackIcon({ size = 16, className, style }: IconProps) {
  return (
    <Stack
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function RectangleIcon({ size = 16, className, style }: IconProps) {
  return (
    <Rectangle
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function CircleIcon({ size = 16, className, style }: IconProps) {
  return (
    <Circle
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function LineIcon({ size = 16, className, style }: IconProps) {
  return (
    <LineSegment
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function ArrowUpRightIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowUpRight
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

export function LinkIcon({ size = 16, className, style }: IconProps) {
  return (
    <LinkSimple
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function UnlinkIcon({ size = 16, className, style }: IconProps) {
  return (
    <LinkSimpleBreak
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FitWidthIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowsOutLineHorizontal
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function CloseGapIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowsInLineHorizontal
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function RippleTrimIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowLineLeft
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlignLeftIcon({ size = 16, className, style }: IconProps) {
  return (
    <AlignLeft
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlignCenterIcon({ size = 16, className, style }: IconProps) {
  return (
    <AlignCenterHorizontal
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlignRightIcon({ size = 16, className, style }: IconProps) {
  return (
    <AlignRight
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlignTopIcon({ size = 16, className, style }: IconProps) {
  return (
    <AlignTop
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlignMiddleIcon({ size = 16, className, style }: IconProps) {
  return (
    <AlignCenterVertical
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function AlignBottomIcon({ size = 16, className, style }: IconProps) {
  return (
    <AlignBottom
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function MoveIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowsOutCardinal
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function RotateIcon({ size = 16, className, style }: IconProps) {
  return (
    <ArrowClockwise
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FlipHorizontalIcon({ size = 16, className, style }: IconProps) {
  return (
    <FlipHorizontal
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function FlipVerticalIcon({ size = 16, className, style }: IconProps) {
  return (
    <FlipVertical
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function KeyboardIcon({ size = 16, className, style }: IconProps) {
  return (
    <Keyboard
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function HistoryIcon({ size = 16, className, style }: IconProps) {
  return (
    <ClockCounterClockwise
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}

export function MarkerIcon({ size = 16, className, style }: IconProps) {
  return (
    <Flag size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function AtomIcon({ size = 16, className, style }: IconProps) {
  return (
    <Atom size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function CubeIcon({ size = 16, className, style }: IconProps) {
  return (
    <Cube size={size} weight={ICON_WEIGHT} className={className} style={style} aria-hidden="true" />
  );
}

export function MonitorPlayIcon({ size = 16, className, style }: IconProps) {
  return (
    <MonitorPlay
      size={size}
      weight={ICON_WEIGHT}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
}
