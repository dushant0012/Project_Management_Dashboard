import React, { useCallback, useEffect, useRef, useState } from "react";

interface DraggableColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  className?: string;
}

/**
 * Standard HSV to 6-digit uppercase HEX (#RRGGBB).
 * h: [0, 360], s: [0, 100], v: [0, 100]
 */
export function hsvToHex(h: number, s: number, v: number): string {
  // Normalize hue into [0, 360)
  const normH = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const val = Math.max(0, Math.min(100, v)) / 100;

  const c = val * sat;
  const x = c * (1 - Math.abs(((normH / 60) % 2) - 1));
  const m = val - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (normH >= 0 && normH < 60) {
    r1 = c;
    g1 = x;
    b1 = 0;
  } else if (normH >= 60 && normH < 120) {
    r1 = x;
    g1 = c;
    b1 = 0;
  } else if (normH >= 120 && normH < 180) {
    r1 = 0;
    g1 = c;
    b1 = x;
  } else if (normH >= 180 && normH < 240) {
    r1 = 0;
    g1 = x;
    b1 = c;
  } else if (normH >= 240 && normH < 300) {
    r1 = x;
    g1 = 0;
    b1 = c;
  } else {
    r1 = c;
    g1 = 0;
    b1 = x;
  }

  const r = Math.max(0, Math.min(255, Math.round((r1 + m) * 255)));
  const g = Math.max(0, Math.min(255, Math.round((g1 + m) * 255)));
  const b = Math.max(0, Math.min(255, Math.round((b1 + m) * 255)));

  const toHex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * 6-digit HEX to HSV.
 */
export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  let clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    clean = clean
      .split("")
      .map(ch => ch + ch)
      .join("");
  }
  if (clean.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(clean)) {
    return { h: 0, s: 100, v: 100 }; // Default to pure red
  }

  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const diff = max - min;

  let h = 0;
  if (diff > 0.00001) {
    if (max === r) {
      h = ((g - b) / diff) % 6;
      if (h < 0) h += 6;
    } else if (max === g) {
      h = (b - r) / diff + 2;
    } else {
      h = (r - g) / diff + 4;
    }
    h = Math.round(h * 60);
  }

  const s = max === 0 ? 0 : Math.round((diff / max) * 100);
  const v = Math.round(max * 100);

  return { h: ((h % 360) + 360) % 360, s, v };
}

export function DraggableColorPicker({ value, onChange, className = "" }: DraggableColorPickerProps) {
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [hexInput, setHexInput] = useState(() => {
    const parsed = hexToHsv(value);
    return hsvToHex(parsed.h, parsed.s, parsed.v);
  });
  const spectrumRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);

  // Sync state if external value changes while not actively dragging
  useEffect(() => {
    if (isDraggingRef.current) return;
    if (value && /^#[0-9a-fA-F]{6}$/i.test(value.trim()) && value.toUpperCase() !== hexInput.toUpperCase()) {
      const nextHsv = hexToHsv(value);
      setHsv(nextHsv);
      setHexInput(hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v));
    }
  }, [value]);

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = spectrumRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, clientY - rect.top));

      const s = Math.round((x / rect.width) * 100);
      const v = Math.round((1 - y / rect.height) * 100);

      setHsv(prev => {
        const next = { ...prev, s, v };
        const newHex = hsvToHex(next.h, next.s, next.v);
        setHexInput(newHex);
        onChange(newHex);
        return next;
      });
    },
    [onChange]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    isDraggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromPointer(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    e.preventDefault();
    updateFromPointer(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleHueChange = (newHue: number) => {
    setHsv(prev => {
      const next = { ...prev, h: newHue };
      const newHex = hsvToHex(next.h, next.s, next.v);
      setHexInput(newHex);
      onChange(newHex);
      return next;
    });
  };

  const handleHexInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toUpperCase();
    setHexInput(raw);
    let formatted = raw.trim();
    if (!formatted.startsWith("#")) formatted = "#" + formatted;
    if (/^#[0-9A-F]{6}$/i.test(formatted)) {
      setHsv(hexToHsv(formatted));
      onChange(formatted);
    }
  };

  return (
    <div className={`space-y-3 select-none ${className}`}>
      {/* 2D Saturation / Value Drag Area */}
      <div
        ref={spectrumRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative h-32 w-full cursor-crosshair rounded-lg border border-slate-200/80 shadow-inner overflow-hidden dark:border-dark-border touch-none"
        style={{
          backgroundColor: `hsl(${hsv.h}, 100%, 50%)`,
        }}
      >
        {/* Saturation gradient (white -> transparent) */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: "linear-gradient(to right, #FFFFFF, rgba(255, 255, 255, 0))",
          }}
        />
        {/* Value/Brightness gradient (transparent -> black) */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: "linear-gradient(to top, #000000, rgba(0, 0, 0, 0))",
          }}
        />
        {/* Drag cursor handle matching the selected color */}
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none h-4 w-4 rounded-full border-2 border-white shadow-[0_0_5px_rgba(0,0,0,0.85)]"
          style={{
            left: `${hsv.s}%`,
            top: `${100 - hsv.v}%`,
            backgroundColor: hexInput,
          }}
        />
      </div>

      {/* Hue Slider */}
      <div>
        <div className="mb-1 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400 dark:text-dark-text3">
          <span>Hue (Color Spectrum)</span>
          <span className="tabular-nums font-mono">{hsv.h}°</span>
        </div>
        <div className="relative flex items-center">
          <input
            type="range"
            min={0}
            max={360}
            value={hsv.h}
            onChange={e => handleHueChange(Number(e.target.value))}
            className="h-3 w-full cursor-pointer appearance-none rounded-md outline-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-slate-800 [&::-webkit-slider-thumb]:shadow-md [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-slate-800 [&::-moz-range-thumb]:shadow-md"
            style={{
              background:
                "linear-gradient(to right, #FF0000 0%, #FFFF00 17%, #00FF00 33%, #00FFFF 50%, #0000FF 67%, #FF00FF 83%, #FF0000 100%)",
            }}
          />
        </div>
      </div>

      {/* Hex value + swatch preview + native picker */}
      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-dark-border dark:bg-dark-bg">
        <label
          className="relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-black/20 shadow-xs overflow-hidden"
          style={{ backgroundColor: hexInput }}
        >
          <input
            type="color"
            value={hexInput.startsWith("#") && hexInput.length === 7 ? hexInput : "#FF0000"}
            onChange={e => {
              const hex = e.target.value.toUpperCase();
              setHexInput(hex);
              setHsv(hexToHsv(hex));
              onChange(hex);
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            title="System color picker"
          />
        </label>
        <div className="flex flex-1 items-center gap-1">
          <span className="text-[10px] font-mono text-slate-400 dark:text-dark-text3">HEX:</span>
          <input
            type="text"
            value={hexInput}
            onChange={handleHexInputChange}
            maxLength={7}
            placeholder="#FF0000"
            className="h-6 w-full rounded border border-slate-200 bg-white px-2 font-mono text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text"
          />
        </div>
      </div>
    </div>
  );
}
