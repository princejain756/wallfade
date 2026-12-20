import { useEffect, type ReactNode } from 'react';
import { Activity, Box, Check, Moon, Pause, Play, RotateCw, Share2, Sun, X } from 'lucide-react';
import type { PhysicsSelfTestResult } from '../core/optimizer';
import type { FreqBandGhz } from '../core/types';
import {
  BAND_OPTIONS, DISPLAY_OPTIONS, PRESET_OPTIONS,
  type DisplayMode, type StudioState,
} from '../state/studioState';
import type { ViewMode } from '../state/urlState';

function SegmentButton({ active, onClick, title, children }: {
  active: boolean; onClick: () => void; title?: string; children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={`inline-flex h-[25px] items-center gap-1 rounded-[4px] px-2 text-[11px] font-medium whitespace-nowrap transition-colors max-lg:h-[23px] max-lg:px-1.5 max-lg:text-[10px] ${
        active
          ? 'bg-panel text-ink shadow-[0_1px_2px_rgba(17,24,39,0.10)]'
          : 'text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function SegGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 items-center rounded-[6px] border border-hairline bg-seg p-[2px]">
      {children}
    </div>
  );
}

export interface TopBarProps {
  state: StudioState;
  isDark: boolean;
  viewMode: ViewMode;
  selfTestPassed: number;
  selfTestTotal: number;
  shareCopied: boolean;
  onPreset: (presetId: string) => void;
  onBand: (band: FreqBandGhz) => void;
  onDisplay: (mode: DisplayMode) => void;
  onViewMode: (mode: ViewMode) => void;
  onTogglePlaying: () => void;
  onShare: () => void;
  onOpenSelfTest: () => void;
  onToggleTheme: () => void;
}

export function TopBar({
  state, isDark, viewMode, selfTestPassed, selfTestTotal, shareCopied,
  onPreset, onBand, onDisplay, onViewMode, onTogglePlaying, onShare, onOpenSelfTest, onToggleTheme,
}: TopBarProps) {
  const rightButton = 'inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[5px] border border-hairline bg-panel px-2 text-[11px] font-medium text-ink transition-colors hover:bg-seg max-lg:h-[23px] max-lg:px-1.5 max-lg:text-[10px]';
  return (
    <header className="no-scrollbar flex min-h-[50px] shrink-0 flex-wrap items-center gap-1 border-b border-hairline bg-panel px-2 py-1 lg:h-[50px] lg:flex-nowrap lg:overflow-x-auto lg:py-0">
      <div className="flex shrink-0 items-baseline gap-0.5 pr-0.5">
        <span className="text-[14px] font-semibold tracking-[-0.025em] text-ink">Wallfade</span>
        <span className="h-[5px] w-[5px] rounded-full bg-crest" aria-hidden="true" />
      </div>

      <SegGroup label="Apartment preset">
        {PRESET_OPTIONS.map((preset) => (
          <SegmentButton key={preset.id} active={state.presetId === preset.id} onClick={() => onPreset(preset.id)}>
            {preset.label}
          </SegmentButton>
        ))}
      </SegGroup>

      <span className="hairline-divider hidden lg:inline-block" aria-hidden="true" />

      <SegGroup label="Frequency band">
        {BAND_OPTIONS.map((band) => (
          <SegmentButton key={band.value} active={state.band === band.value} onClick={() => onBand(band.value)}>
            {band.label}
          </SegmentButton>
        ))}
      </SegGroup>

      <span className="hairline-divider hidden lg:inline-block" aria-hidden="true" />

      <SegGroup label="Display mode">
        {DISPLAY_OPTIONS.map((mode) => (
          <SegmentButton key={mode.value} active={state.displayMode === mode.value} onClick={() => onDisplay(mode.value)}>
            {mode.label}
          </SegmentButton>
        ))}
      </SegGroup>

      <button
        type="button"
        onClick={onTogglePlaying}
        aria-pressed={state.playing}
        aria-label={state.playing ? 'Pause wave animation' : 'Play wave animation'}
        title={state.playing ? 'Pause FDTD wave stepping' : 'Play FDTD wave stepping'}
        className={`${rightButton} h-[27px]`}
      >
        {state.playing ? <Pause size={11} strokeWidth={2.2} /> : <Play size={11} strokeWidth={2.2} />}
        <span>{state.playing ? 'Pause' : 'Play'}</span>
      </button>

      <span className="hairline-divider hidden lg:inline-block" aria-hidden="true" />

      <SegGroup label="View">
        <SegmentButton active={viewMode === '2d'} onClick={() => onViewMode('2d')} title="Interactive 2D RF drafting studio">
          2D Studio
        </SegmentButton>
        <SegmentButton active={viewMode === '3d'} onClick={() => onViewMode('3d')} title="Interactive 3D extruded apartment cutaway">
          <Box size={12} strokeWidth={2} aria-hidden="true" />
          3D Cutaway
        </SegmentButton>
      </SegGroup>

      <div className="ml-auto flex shrink-0 items-center gap-1 pl-1">
        <button
          type="button"
          onClick={onShare}
          title="Copy a shareable link to this exact placement and view"
          className={rightButton}
        >
          {shareCopied ? (
            <Check size={12} strokeWidth={2.3} aria-hidden="true" className="text-strong" />
          ) : (
            <Share2 size={12} strokeWidth={2} aria-hidden="true" />
          )}
          <span aria-live="polite">{shareCopied ? 'Copied' : 'Share'}</span>
        </button>
        <button
          type="button"
          onClick={onOpenSelfTest}
          title="Open engine self-test"
          className={rightButton}
        >
          <Activity size={12} strokeWidth={2} aria-hidden="true" />
          Self-Test
          <span className="numeral inline-flex items-center gap-1 font-mono text-[10px] text-muted">
            <span className="h-[5px] w-[5px] rounded-full bg-strong" aria-hidden="true" />
            {selfTestPassed}/{selfTestTotal}
          </span>
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? 'Switch to Daylight drafting theme' : 'Switch to Dark RF Lab theme'}
          title={isDark ? 'Daylight drafting bench' : 'Dark RF Lab'}
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[5px] border border-hairline bg-panel text-ink transition-colors hover:bg-seg"
        >
          {isDark ? <Sun size={13} strokeWidth={2} /> : <Moon size={13} strokeWidth={2} />}
        </button>
      </div>
    </header>
  );
}

export interface SelfTestModalProps {
  open: boolean;
  result: PhysicsSelfTestResult;
  onClose: () => void;
  onRerun: () => void;
}

export function SelfTestModal({ open, result, onClose, onRerun }: SelfTestModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <div
      className={open ? 'fixed inset-0 z-50 flex items-center justify-center bg-[rgba(8,12,18,0.45)] p-4' : 'hidden'}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="selftest-title"
        className="panel-shadow w-full max-w-[540px] overflow-hidden rounded-[10px] border border-hairline bg-panel"
      >
        <div className="flex items-start justify-between gap-3 border-b border-hairline px-4 py-3.5">
          <div>
            <h2 id="selftest-title" className="text-[14px] font-semibold tracking-[-0.01em] text-ink">Engine Self-Test</h2>
            <p className="numeral mt-1 font-mono text-[11px] text-muted" role="status" aria-live="polite">
              {result.passedCount} of {result.totalCount} passed in {result.durationMs.toFixed(1)} ms
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onRerun}
              className="inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border border-hairline bg-panel px-2.5 text-[11.5px] font-medium text-ink transition-colors hover:bg-seg"
            >
              <RotateCw size={12} strokeWidth={2.1} aria-hidden="true" />
              Re-run
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close self-test"
              className="grid h-[28px] w-[28px] place-items-center rounded-[6px] border border-hairline bg-panel text-muted transition-colors hover:bg-seg hover:text-ink"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </div>
        </div>
        <ul className="divide-y divide-hairline">
          {result.checks.map((check) => (
            <li key={check.id} className="flex items-start gap-3 px-4 py-2.5">
              <span className={`${check.passed ? 'is-pass' : 'is-fail'} mt-0.5 w-[38px] shrink-0 rounded-[4px] px-1.5 py-0.5 text-center font-mono text-[10px] font-semibold`}>
                {check.passed ? 'Pass' : 'Fail'}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-medium leading-snug text-ink">{check.name}</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted [overflow-wrap:anywhere]">{check.detail}</p>
              </div>
              <span className="numeral shrink-0 pt-0.5 font-mono text-[10.5px] text-muted">{check.durationMs.toFixed(1)} ms</span>
            </li>
          ))}
        </ul>
        <div className="border-t border-hairline bg-seg px-4 py-2.5 text-[11px] leading-relaxed text-muted">
          Checks run locally against the ITU-R P.2040-3 ray engine, socket-constrained optimizers and the CFL-locked 2D FDTD grid. No network calls.
        </div>
      </div>
    </div>
  );
}
