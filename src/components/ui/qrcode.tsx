import QRCode from 'qrcode';
import { useEffect, useRef } from 'react';

interface QRCodeCanvasProps {
  /** Text to encode. */
  value: string;
  /** Resolution of the drawn bitmap in pixels. The displayed size comes from `className`, so this can be larger than on screen for sharp modules on high-DPI displays. */
  size?: number;
  level?: 'L' | 'M' | 'Q' | 'H';
  /** Classes for the canvas. Sizing classes such as `size-52` and `max-w-full` control the displayed size. */
  className?: string;
}

export function QRCodeCanvas({ value, size = 256, level = 'M', className }: QRCodeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    QRCode.toCanvas(
      canvas,
      value,
      {
        width: size,
        margin: 1,
        errorCorrectionLevel: level,
      },
      (error) => {
        if (error) {
          console.error('QR Code generation error:', error);
          return;
        }
        // The library pins the canvas's CSS size with an inline style, which
        // overrides any sizing classes in `className`. Drop it so the classes
        // are what size the code on screen.
        canvas.style.width = '';
        canvas.style.height = '';
      }
    );
  }, [value, size, level]);

  return <canvas ref={canvasRef} className={className} />;
}
