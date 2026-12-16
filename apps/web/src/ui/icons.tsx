import type { CSSProperties } from 'react';
import { Folder } from '@phosphor-icons/react/dist/ssr/Folder';
import { FolderOpen } from '@phosphor-icons/react/dist/ssr/FolderOpen';
import { Gear } from '@phosphor-icons/react/dist/ssr/Gear';
import { Desktop } from '@phosphor-icons/react/dist/ssr/Desktop';
import { Sun } from '@phosphor-icons/react/dist/ssr/Sun';
import { Moon } from '@phosphor-icons/react/dist/ssr/Moon';
import { ClosedCaptioning } from '@phosphor-icons/react/dist/ssr/ClosedCaptioning';
import { Cpu } from '@phosphor-icons/react/dist/ssr/Cpu';
import { DotsThree } from '@phosphor-icons/react/dist/ssr/DotsThree';
import { FileText } from '@phosphor-icons/react/dist/ssr/FileText';
import { Microphone } from '@phosphor-icons/react/dist/ssr/Microphone';
import { PencilSimple } from '@phosphor-icons/react/dist/ssr/PencilSimple';
import { Translate } from '@phosphor-icons/react/dist/ssr/Translate';
import { Trash } from '@phosphor-icons/react/dist/ssr/Trash';
import { MagnetStraight } from '@phosphor-icons/react/dist/ssr/MagnetStraight';
import { Crop } from '@phosphor-icons/react/dist/ssr/Crop';
import { CaretUp } from '@phosphor-icons/react/dist/ssr/CaretUp';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr/ArrowLeft';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr/ArrowRight';
import { ArrowUp } from '@phosphor-icons/react/dist/ssr/ArrowUp';
import { ArrowUUpLeft } from '@phosphor-icons/react/dist/ssr/ArrowUUpLeft';
import { ArrowUUpRight } from '@phosphor-icons/react/dist/ssr/ArrowUUpRight';
import { CaretDown } from '@phosphor-icons/react/dist/ssr/CaretDown';
import { CaretLeft } from '@phosphor-icons/react/dist/ssr/CaretLeft';
import { CaretRight } from '@phosphor-icons/react/dist/ssr/CaretRight';
import { Check } from '@phosphor-icons/react/dist/ssr/Check';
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
import { Pause } from '@phosphor-icons/react/dist/ssr/Pause';
import { Play } from '@phosphor-icons/react/dist/ssr/Play';
import { Plus } from '@phosphor-icons/react/dist/ssr/Plus';
import { PencilSimpleLine } from '@phosphor-icons/react/dist/ssr/PencilSimpleLine';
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
