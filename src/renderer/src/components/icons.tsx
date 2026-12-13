// 自绘图标：16px 网格、1.5px 线宽、圆角端点。颜色跟随 currentColor。
import type { ReactNode, SVGProps } from "react";

type P = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number };

function svg(children: ReactNode, fill = false) {
  return function Icon({ size = 16, className, ...rest }: P) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill={fill ? "currentColor" : "none"}
        stroke={fill ? "none" : "currentColor"}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={className ? `ico ${className}` : "ico"}
        {...rest}
      >
        {children}
      </svg>
    );
  };
}

export const IPlus = svg(<path d="M8 3.25v9.5M3.25 8h9.5" />);
export const ISearch = svg(
  <>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.25 10.25 3 3" />
  </>,
);
export const IGear = svg(
  <>
    <circle cx="8" cy="8" r="2" />
    <path d="M8 1.75v1.5M8 12.75v1.5M14.25 8h-1.5M3.25 8h-1.5M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06M12.42 12.42l-1.06-1.06M4.64 4.64 3.58 3.58" />
  </>,
);
export const IArchive = svg(
  <>
    <rect x="2" y="2.75" width="12" height="3.5" rx="1" />
    <path d="M3.25 6.25v6a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1v-6M6.5 9h3" />
  </>,
);
export const IStop = svg(
  <>
    <path d="M5.4 1.75h5.2l3.65 3.65v5.2l-3.65 3.65H5.4L1.75 10.6V5.4z" />
    <path d="M6 6h4v4H6z" />
  </>,
);
export const IRail = svg(
  <>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <path d="M10 2.75v10.5" />
  </>,
);
export const IHash = svg(<path d="M6 2.5 5 13.5M11 2.5l-1 11M2.75 5.75h10.5M2.25 10.25h10.5" />);
export const IDiscuss = svg(
  <>
    <path d="M2 3.75a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5.5L3 10.5V8.75H3a1 1 0 0 1-1-1z" />
    <path d="M10.5 5.75H13a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1v1.75l-2.5-1.75h-3a1 1 0 0 1-1-1V8.75" />
  </>,
);
export const IPin = svg(
  <>
    <path d="M9.75 1.75 14.25 6.25 11.5 7.5 9 10l-.25 3L3 7.25l3-.25L8.5 4.5z" />
    <path d="M5.5 10.5 2 14" />
  </>,
);
export const IChevronRight = svg(<path d="m6 3.5 4.5 4.5L6 12.5" />);
export const IChevronLeft = svg(<path d="M10 3.5 5.5 8l4.5 4.5" />);
export const IChevronDown = svg(<path d="M3.5 6 8 10.5 12.5 6" />);
export const ICheck = svg(<path d="m3 8.5 3.25 3.25L13 5" />);
export const IX = svg(<path d="m4 4 8 8M12 4l-8 8" />);
export const ICopy = svg(
  <>
    <rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.5" />
    <path d="M10.75 5.25V3.5a1.25 1.25 0 0 0-1.25-1.25h-6A1.25 1.25 0 0 0 2.25 3.5v6a1.25 1.25 0 0 0 1.25 1.25h1.75" />
  </>,
);
export const ITerminal = svg(
  <>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <path d="m4.5 6.25 2 1.75-2 1.75M8.25 10.25h3.25" />
  </>,
);
export const IFile = svg(
  <>
    <path d="M9.25 1.75H4.5a1.25 1.25 0 0 0-1.25 1.25v10a1.25 1.25 0 0 0 1.25 1.25h7a1.25 1.25 0 0 0 1.25-1.25V5.25z" />
    <path d="M9.25 1.75v3.5h3.5" />
  </>,
);
export const IClip = svg(<path d="M13.1 7.4 8.2 12.3a3.2 3.2 0 0 1-4.5-4.5l5.2-5.2a2.1 2.1 0 0 1 3 3L6.7 10.8a1 1 0 0 1-1.45-1.45L10 4.6" />);
export const IImage = svg(
  <>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <circle cx="5.5" cy="6.25" r="1.1" />
    <path d="m2.25 11.75 3.5-3.25 2.5 2.25 2-1.75 3.5 3" />
  </>,
);
export const IEdit = svg(<path d="M10.5 2.5 13.5 5.5 5.5 13.5H2.5V10.5zM9 4l3 3" />);
export const ITool = svg(<path d="M10.2 2.1a3.25 3.25 0 0 0-3.9 4.35L2.2 10.55a1.45 1.45 0 0 0 2.05 2.05l4.1-4.1a3.25 3.25 0 0 0 4.35-3.9l-2.05 2.05-1.65-.4-.4-1.65z" />);
export const IBranch = svg(
  <>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="5" r="1.5" />
    <path d="M4.5 5v6M11.5 6.5c0 2.5-2 3-4 3.25-1.5.2-3 .75-3 1.75" />
  </>,
);
export const IMerge = svg(
  <>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="10" r="1.5" />
    <path d="M4.5 5v6M4.5 5c0 3 2.5 5 5.5 5" />
  </>,
);
export const IRefresh = svg(
  <>
    <path d="M13.25 7.25A5.25 5.25 0 0 0 3.6 4.75M2.75 8.75a5.25 5.25 0 0 0 9.65 2.5" />
    <path d="M3.25 2v3h3M12.75 14v-3h-3" />
  </>,
);
export const IUndo = svg(
  <>
    <path d="M3.25 2.75v3.5h3.5" />
    <path d="M3.5 6.25A5.25 5.25 0 1 1 3.25 10" />
  </>,
);
export const IShield = svg(
  <>
    <path d="M8 1.75 13 3.5v4c0 3.2-2.15 5.5-5 6.75C5.15 13 3 10.7 3 7.5v-4z" />
    <path d="m5.75 8 1.5 1.5 3-3" />
  </>,
);
export const IAlert = svg(
  <>
    <path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.4 9.5a1 1 0 0 1-.87 1.5H2.6a1 1 0 0 1-.87-1.5z" />
    <path d="M8 6.25v3M8 11.5v.01" />
  </>,
);
export const IInfo = svg(
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 7.25v4M8 4.75v.01" />
  </>,
);
export const IErrorCircle = svg(
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="m5.75 5.75 4.5 4.5M10.25 5.75l-4.5 4.5" />
  </>,
);
export const ISend = svg(<path d="M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25" />);
export const IAt = svg(
  <>
    <circle cx="8" cy="8" r="2.5" />
    <path d="M10.5 8v1a1.75 1.75 0 0 0 3.5 0V8a6 6 0 1 0-2.4 4.8" />
  </>,
);
export const ISlash = svg(<path d="m10.5 2.5-5 11" />);
export const IUsers = svg(
  <>
    <circle cx="6" cy="5.5" r="2.25" />
    <path d="M1.75 13.25c.4-2.3 2.1-3.5 4.25-3.5s3.85 1.2 4.25 3.5" />
    <path d="M10.5 3.5a2.25 2.25 0 0 1 0 4.25M12 9.9c1.2.45 2 1.5 2.25 3.35" />
  </>,
);
export const IRole = svg(
  <>
    <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2" />
    <circle cx="8" cy="6.5" r="1.75" />
    <path d="M4.75 11.25c.5-1.5 1.75-2.25 3.25-2.25s2.75.75 3.25 2.25" />
  </>,
);
export const ICard = svg(
  <>
    <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.5" />
    <circle cx="5.5" cy="7.25" r="1.25" />
    <path d="M3.75 10.25c.3-.9 1-1.35 1.75-1.35s1.45.45 1.75 1.35M9.25 6.5h3M9.25 9h2" />
  </>,
);
export const IPlug = svg(
  <>
    <path d="M5.5 1.75v3M10.5 1.75v3M3.75 4.75h8.5v2.5a4.25 4.25 0 0 1-8.5 0z" />
    <path d="M8 11.5v2.75" />
  </>,
);
export const ISun = svg(
  <>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.75v1.25M8 13v1.25M14.25 8H13M3 8H1.75M12.42 3.58l-.88.88M4.46 11.54l-.88.88M12.42 12.42l-.88-.88M4.46 4.46l-.88-.88" />
  </>,
);
export const IMoon = svg(<path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z" />);
export const IMonitor = svg(
  <>
    <rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" />
    <path d="M5.75 14.25h4.5M8 11.25v3" />
  </>,
);
export const ILock = svg(
  <>
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2" />
  </>,
);
export const ISnow = svg(<path d="M8 1.75v12.5M2.6 4.88l10.8 6.24M2.6 11.12l10.8-6.24M6.25 2.75 8 4.25l1.75-1.5M6.25 13.25 8 11.75l1.75 1.5" />);
export const IMore = svg(
  <>
    <circle cx="3.5" cy="8" r=".9" fill="currentColor" />
    <circle cx="8" cy="8" r=".9" fill="currentColor" />
    <circle cx="12.5" cy="8" r=".9" fill="currentColor" />
  </>,
);
export const IArrowDown = svg(<path d="M8 3v9.5M3.75 8.25 8 12.5l4.25-4.25" />);
export const IFolder = svg(<path d="M1.75 4.25a1 1 0 0 1 1-1h3.5l1.5 1.5h5.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" />);
export const IDiff = svg(
  <>
    <path d="M9.25 1.75H4.5a1.25 1.25 0 0 0-1.25 1.25v10a1.25 1.25 0 0 0 1.25 1.25h7a1.25 1.25 0 0 0 1.25-1.25V5.25z" />
    <path d="M8 5.5v3.5M6.25 7.25h3.5M6.25 11h3.5" />
  </>,
);
export const IThought = svg(
  <>
    <path d="M8 2.25a4.25 4.25 0 0 0-2.5 7.7v1.55h5V9.95A4.25 4.25 0 0 0 8 2.25z" />
    <path d="M6 13.75h4" />
  </>,
);
export const ISubagent = svg(
  <>
    <rect x="1.75" y="2" width="5.5" height="4.5" rx="1" />
    <rect x="8.75" y="9.5" width="5.5" height="4.5" rx="1" />
    <path d="M4.5 6.5v3.25a1.5 1.5 0 0 0 1.5 1.5h2.75" />
  </>,
);
export const IGlobe = svg(
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M1.75 8h12.5M8 1.75c1.75 1.75 2.5 3.9 2.5 6.25S9.75 12.5 8 14.25C6.25 12.5 5.5 10.35 5.5 8S6.25 3.5 8 1.75z" />
  </>,
);
export const ITask = svg(
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="m5.5 8.25 1.75 1.75 3.25-3.5" />
  </>,
);
export const IInterrupt = svg(
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M6.25 5.75v4.5M9.75 5.75v4.5" />
  </>,
);
export const IStar = svg(<path d="m8 1.9 1.85 3.95 4.3.5-3.2 2.95.85 4.25L8 11.4l-3.8 2.15.85-4.25-3.2-2.95 4.3-.5z" />, true);
export const IClock = svg(
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 4.75V8l2.25 1.5" />
  </>,
);
export const IKeyboard = svg(
  <>
    <rect x="1.5" y="3.75" width="13" height="8.5" rx="1.5" />
    <path d="M4.25 6.5h.01M6.75 6.5h.01M9.25 6.5h.01M11.75 6.5h.01M5 9.5h6" />
  </>,
);
export const IDoc = svg(
  <>
    <path d="M9.25 1.75H4.5a1.25 1.25 0 0 0-1.25 1.25v10a1.25 1.25 0 0 0 1.25 1.25h7a1.25 1.25 0 0 0 1.25-1.25V5.25z" />
    <path d="M9.25 1.75v3.5h3.5M5.75 8.5h4.5M5.75 11h3" />
  </>,
);
export const ILink = svg(
  <>
    <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.6.6" />
    <path d="M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.6-.6" />
  </>,
);

/** 转圈：工具调用进行中 */
export function ISpinner({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className="ico spin" aria-hidden="true">
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" />
      <path d="M13.75 8A5.75 5.75 0 0 0 8 2.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** 应用标志：三位成员围着一张桌子，你在中间 */
/** 群匠的 @：三段彩色外圈是群里的几位成员，@ 谁谁开工（和 build/icon-small.svg 同一套画法） */
export function AppMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" aria-hidden="true" className="app-mark">
      <rect x="4" y="4" width="248" height="248" rx="52" fill="#111a2d" />
      <g fill="none">
        <path d="M168.37 203.93A86 86 0 0 1 42.05 125" stroke="#FF7A59" strokeWidth="32" />
        <path d="M42.05 125A86 86 0 0 1 173.57 55.07" stroke="#4ADE80" strokeWidth="32" />
        <path d="M173.57 55.07A86 86 0 0 1 213.53 136.99" stroke="#60A5FA" strokeWidth="32" />
        <circle cx="120" cy="128" r="30" stroke="#fff" strokeWidth="30" />
        <path d="M150 98V140C150 158 169.8 156.3 186 150" stroke="#fff" strokeWidth="30" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export const IPause = svg(
  <>
    <path d="M5.5 3.5v9M10.5 3.5v9" />
  </>,
);

export const IPlay = svg(
  <>
    <path d="M5 3.2v9.6L12.5 8z" />
  </>,
);

export const IHandoff = svg(
  <>
    <path d="M2.5 5.5h9M9 3l2.5 2.5L9 8" />
    <path d="M13.5 10.5h-9M7 8l-2.5 2.5L7 13" />
  </>,
);

export const IPhone = svg(
  <>
    <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.75" />
    <path d="M7 12h2" />
  </>,
);
