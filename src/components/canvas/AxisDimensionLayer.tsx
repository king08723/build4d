import React from 'react';

export interface AxisDimensionLayerProps {
  visible: boolean;
  hasWalls: boolean;
  bounds: { minX?: number; minY?: number; maxX: number; maxY: number };
  xAxes: number[];
  yAxes: number[];
  dimColor: string;
  northAngleDeg: number;
}

export const AxisDimensionLayer: React.FC<AxisDimensionLayerProps> = React.memo(
  ({ visible, hasWalls, bounds, xAxes, yAxes, dimColor, northAngleDeg }) => {
    if (!visible || !hasWalls) return null;

    const minX = bounds.minX ?? (xAxes.length > 0 ? xAxes[0] : 0);
    const minY = bounds.minY ?? (yAxes.length > 0 ? yAxes[0] : 0);
    const maxX = bounds.maxX;
    const maxY = bounds.maxY;
    const totalW = Math.round(maxX - minX);
    const totalH = Math.round(maxY - minY);

    return (
      <g pointerEvents="none">
        {/* Top Segment & Overall Dimension Chain */}
        <line x1={minX} y1={minY - 560} x2={maxX} y2={minY - 560} stroke={dimColor} strokeWidth={12} />
        <line x1={minX} y1={minY - 960} x2={maxX} y2={minY - 960} stroke={dimColor} strokeWidth={12} />
        {xAxes.map((ax, i) => (
          <g key={`xd_${ax}`}>
            <line x1={ax} y1={minY - 200} x2={ax} y2={minY - 1060} stroke={dimColor} strokeWidth={10} opacity={0.6} />
            <line x1={ax - 55} y1={minY - 505} x2={ax + 55} y2={minY - 615} stroke={dimColor} strokeWidth={18} />
            {i < xAxes.length - 1 && xAxes[i + 1] - ax >= 300 && (
              <text
                x={(ax + xAxes[i + 1]) / 2}
                y={minY - 640}
                textAnchor="middle"
                fill={dimColor}
                fontSize={145}
                fontFamily="JetBrains Mono, monospace"
              >
                {Math.round(xAxes[i + 1] - ax)}
              </text>
            )}
          </g>
        ))}
        <text
          x={(minX + maxX) / 2}
          y={minY - 1040}
          textAnchor="middle"
          fill={dimColor}
          fontSize={165}
          fontWeight={600}
          fontFamily="JetBrains Mono, monospace"
        >
          {totalW}
        </text>

        {/* Left Segment & Overall Dimension Chain */}
        <line x1={minX - 560} y1={minY} x2={minX - 560} y2={maxY} stroke={dimColor} strokeWidth={12} />
        <line x1={minX - 960} y1={minY} x2={minX - 960} y2={maxY} stroke={dimColor} strokeWidth={12} />
        {yAxes.map((ay, i) => (
          <g key={`yd_${ay}`}>
            <line x1={minX - 200} y1={ay} x2={minX - 1060} y2={ay} stroke={dimColor} strokeWidth={10} opacity={0.6} />
            <line x1={minX - 505} y1={ay - 55} x2={minX - 615} y2={ay + 55} stroke={dimColor} strokeWidth={18} />
            {i < yAxes.length - 1 && yAxes[i + 1] - ay >= 300 && (
              <text
                x={minX - 660}
                y={(ay + yAxes[i + 1]) / 2}
                textAnchor="middle"
                fill={dimColor}
                fontSize={145}
                fontFamily="JetBrains Mono, monospace"
                transform={`rotate(-90, ${minX - 660}, ${(ay + yAxes[i + 1]) / 2})`}
              >
                {Math.round(yAxes[i + 1] - ay)}
              </text>
            )}
          </g>
        ))}
        <text
          x={minX - 1050}
          y={(minY + maxY) / 2}
          textAnchor="middle"
          fill={dimColor}
          fontSize={165}
          fontWeight={600}
          fontFamily="JetBrains Mono, monospace"
          transform={`rotate(-90, ${minX - 1050}, ${(minY + maxY) / 2})`}
        >
          {totalH}
        </text>

        {/* North Arrow */}
        <g transform={`translate(${maxX + 680}, ${minY - 620}) rotate(${northAngleDeg})`}>
          <circle r={240} fill="none" stroke={dimColor} strokeWidth={16} />
          <line x1={0} y1={240} x2={0} y2={-280} stroke={dimColor} strokeWidth={18} />
          <polygon points="0,-290 -90,-70 0,-130 90,-70" fill={dimColor} />
          <text
            y={-340}
            textAnchor="middle"
            fill={dimColor}
            fontSize={180}
            fontWeight={700}
            fontFamily="Plus Jakarta Sans, sans-serif"
          >
            N
          </text>
        </g>
      </g>
    );
  }
);

AxisDimensionLayer.displayName = 'AxisDimensionLayer';
