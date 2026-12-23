// v6.1：统一线性 SVG 图标集（24×24，stroke=currentColor，风格统一）
// 覆盖：工具栏 / 手机浮动按钮 / 二级选项栏（道路 12 种、密度、产业、市政设施、地形、公交线路）
const SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const svg = (body) => SVG_OPEN + body + '</svg>';

// 道路：按车道数 / 单双向 / 高架·隧道·环岛·公交道·高速程序化生成，保证风格与逻辑完全统一
function buildRoadIcon(t) {
  const lanes = (t === 3 || t === 5 || t === 10) ? 4 : (t === 6 || t === 7) ? 6 : 2;
  const oneway = t === 2 || t === 5 || t === 7;
  if (t === 11) {
    // 环岛
    return svg(
      '<circle cx="12" cy="12" r="6.2"/>' +
      '<circle cx="12" cy="12" r="2.2"/>' +
      '<path d="M12 2.2 V5.8 M21.8 12 H18.2 M12 21.8 V18.2 M2.2 12 H5.8"/>' +
      '<path d="M12 3.4 L14 5.4 M12 3.4 L10 5.4"/>' +
      '<path d="M20.6 12 L18.6 14 M20.6 12 L18.6 10"/>' +
      '<path d="M12 20.6 L10 18.6 M12 20.6 L14 18.6"/>' +
      '<path d="M3.4 12 L5.4 10 M3.4 12 L5.4 14"/>'
    );
  }
  if (t === 12) {
    // 隧道：拱形洞口 + 中央车道线
    return svg(
      '<path d="M3 21 V11.5 A9 9 0 0 1 21 11.5 V21"/>' +
      '<path d="M6.5 21 V12 A5.5 5.5 0 0 1 17.5 12 V21"/>' +
      '<path d="M12 13 V15 M12 17 V19" stroke-width="1.4"/>' +
      '<path d="M10.4 20.5 L11.2 13 M13.6 20.5 L12.8 13" stroke-width="1.2" opacity="0.7"/>'
    );
  }
  if (t === 4 || t === 10) {
    // 高架桥：侧视桥面 + 桥墩 + 上方双向/单向车流箭头
    const arrows = oneway
      ? '<path d="M12 6.6 V3.4 M10.6 4.8 L12 3.4 L13.4 4.8"/>'
      : '<path d="M8.6 6.6 V3.6 M7.4 4.8 L8.6 3.6 L9.8 4.8"/><path d="M15.4 3.6 V6.6 M14.2 5.4 L15.4 6.6 L16.6 5.4"/>';
    const deck = lanes === 4
      ? '<path d="M2.8 9.2 H21.2 M4.2 12.2 H19.8"/><path d="M12 9.2 V12.2" stroke-width="1.4"/>'
      : '<path d="M2.8 9.2 H21.2 M4.2 12.2 H19.8"/>';
    return svg(deck + '<path d="M6.5 12.2 V20.5 M17.5 12.2 V20.5"/><path d="M4.5 20.5 H19"/>' + arrows);
  }
  if (t === 8) {
    // 高速公路：双向分隔车道 + 中央隔离带 + 双向箭头 + 两侧速度线
    return svg(
      '<path d="M9.4 2.8 H14.6 L18.8 21.2 H5.2 Z"/>' +
      '<path d="M11.7 3 V21 M12.3 3 V21" stroke-width="1.2"/>' +
      '<path d="M7.6 10.2 V5 M6.5 6.1 L7.6 5 L8.7 6.1" stroke-width="1.4"/>' +
      '<path d="M16.4 13.8 V19 M15.3 17.9 L16.4 19 L17.5 17.9" stroke-width="1.4"/>' +
      '<path d="M2.6 7.5 H4 M1.8 11.5 H3.6 M20 7.5 H21.4 M20.4 11.5 H22.2" stroke-width="1.3" opacity="0.85"/>'
    );
  }
  // 常规道路 / 单行道 / 公交道
  let parts = '<path d="M8.2 2.8 H15.8 L19.6 21.2 H4.4 Z"/>';
  // 车道分隔线：中心线 / 侧车道线
  const topY = 3.4, botY = 20.6, topHalf = 3.55, botHalf = 7.2;
  for (let k = 1; k < lanes; k++) {
    const f = -0.5 + k / lanes;
    const x1 = 12 + f * topHalf, x2 = 12 + f * botHalf;
    const isCenter = Math.abs(f) < 1e-6;
    if (isCenter && !oneway) {
      // 双向：中央双实线
      parts += `<path d="M${(x1 - 0.38).toFixed(2)} ${topY} L${(x2 - 0.62).toFixed(2)} ${botY}" stroke-width="1.05"/>`;
      parts += `<path d="M${(x1 + 0.38).toFixed(2)} ${topY} L${(x2 + 0.62).toFixed(2)} ${botY}" stroke-width="1.05"/>`;
    } else {
      parts += `<path d="M${x1.toFixed(2)} ${topY} L${x2.toFixed(2)} ${botY}" stroke-width="1.15" stroke-dasharray="2.1 2.3"/>`;
    }
  }
  if (t === 9) {
    // 公交专用道：车道框 + 中央公交车正面
    parts +=
      '<rect x="8.9" y="7.6" width="6.2" height="9.4" rx="1.4" fill="var(--icon-bg, none)"/>' +
      '<path d="M9.4 10.6 H14.6 M9.6 15.4 H10.2 M13.8 15.4 H14.4"/>';
  } else if (oneway) {
    parts +=
      '<path d="M12 11.6 V4.7" stroke-width="1.5"/>' +
      '<path d="M9.9 6.8 L12 4.6 L14.1 6.8" stroke-width="1.5"/>';
  } else {
    // 双向：左半幅向上、右半幅向下
    parts +=
      '<path d="M9.8 9 V5.2 M8.7 6.3 L9.8 5.1 L10.9 6.3" stroke-width="1.35"/>' +
      '<path d="M14.2 15 V18.8 M13.1 17.7 L14.2 18.9 L15.3 17.7" stroke-width="1.35"/>';
  }
  return svg(parts);
}

const I = {};
for (let t = 1; t <= 12; t++) I['road_' + t] = buildRoadIcon(t);

// 密度（三根柱：亮起条数表示低 / 中 / 高）
for (let d = 0; d < 3; d++) {
  const bar = (x, y, h, on) => `<rect x="${x}" y="${y}" width="3.6" height="${h}" rx="0.6"${on ? ' fill="currentColor"' : ''}/>`;
  I['density_' + d] = svg(
    bar(4.6, 15.2, 4.4, true) + bar(10.2, 12.2, 7.4, d >= 1) + bar(15.8, 8.2, 11.4, d >= 2) +
    '<path d="M3.2 19.8 H20.8"/>'
  );
}

// 产业（工业 / 农业 / 林业 / 矿业 / 石油）
I.ind_0 = svg('<path d="M3.5 20 V10.5 L8.8 13.6 V10.5 L14.1 13.6 V10.5 L20.5 13.6 V20 Z"/><path d="M16.6 8 V4.5 H19.6 V11"/><path d="M7 20 V16.2 H10.2 V20"/>');
I.ind_1 = svg('<path d="M12 21 V6"/><path d="M12 9 C9.8 9 8.4 7.6 8.4 5.4 M12 9 C14.2 9 15.6 7.6 15.6 5.4 M12 13.6 C9.8 13.6 8.4 12.2 8.4 10 M12 13.6 C14.2 13.6 15.6 12.2 15.6 10 M12 18.2 C9.8 18.2 8.4 16.8 8.4 14.6 M12 18.2 C14.2 18.2 15.6 16.8 15.6 14.6"/>');
I.ind_2 = svg('<path d="M12 21 V15"/><path d="M12 15 C8.2 15 5.8 12.3 6.5 8.9 C6.9 6.3 9 4.5 12 4.5 C15 4.5 17.1 6.3 17.5 8.9 C18.2 12.3 15.8 15 12 15 Z"/>');
I.ind_3 = svg('<path d="M4.6 19.6 L14.2 10"/><path d="M9.8 5.2 C13.2 5 16.8 6.8 19 9.8 L16.5 11.8 C14.6 9.4 12.2 8 9.6 7.8 Z"/><path d="M15.2 9 L18.6 5.6"/>');
I.ind_4 = svg('<path d="M6.5 7 C6.5 5.8 9 5 12 5 C15 5 17.5 5.8 17.5 7 V17 C17.5 18.2 15 19 12 19 C9 19 6.5 18.2 6.5 17 Z"/><path d="M6.5 9.6 C6.5 10.8 9 11.6 12 11.6 C15 11.6 17.5 10.8 17.5 9.6 M6.5 14.4 C6.5 15.6 9 16.4 12 16.4 C15 16.4 17.5 15.6 17.5 14.4"/>');

// 市政设施 / 能源 / 水务 / 地标
I.svc_garbage = svg('<path d="M5 7 H19 M9 7 V4.8 H15 V7 M6.6 7 L7.6 20 H16.4 L17.4 7 M10 11 V16 M14 11 V16"/>');
I.svc_sewage = svg('<path d="M3.8 8 H8.6 A2 2 0 0 1 10.6 10 V14 A2 2 0 0 0 12.6 16 H20.2"/><path d="M4 12.2 H7 M4 16.2 H7"/><path d="M17.2 3.6 C15.8 5.6 14.8 7.1 14.8 8.6 A2.5 2.5 0 0 0 19.8 8.6 C19.8 7.1 18.8 5.6 17.2 3.6 Z"/>');
I.svc_fire = svg('<path d="M12 21 C8 21 5 18 5 14 C5 10.5 7.8 8.2 9 5 C9.5 6.8 10.6 7.8 11.5 8.2 C11.2 6 12.2 4 13.8 2.8 C13.6 5 14.6 6.8 16.2 8.8 C17.4 10.3 18.5 11.8 18.5 14 C18.5 17.8 15.8 21 12 21 Z"/><path d="M12 18 C10.4 18 9.2 16.9 9.2 15.4 C9.2 14 10.2 13 11.2 11.8 C11.6 12.8 12.6 13.3 13.2 14.2 C13.8 15 14.2 15.8 14.2 16.5 C14.2 17.4 13.2 18 12 18 Z"/>');
I.svc_health = svg('<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M12 8 V16 M8 12 H16"/>');
I.svc_edu = svg('<path d="M2.5 9.5 L12 5 L21.5 9.5 L12 14 Z"/><path d="M6.5 11.8 V16.2 C8.5 18 15.5 18 17.5 16.2 V11.8 M21.5 9.5 V15"/>');
I.svc_police = svg('<path d="M12 3.2 L19.5 6 V11.5 C19.5 16 16.4 19.3 12 21 C7.6 19.3 4.5 16 4.5 11.5 V6 Z"/><path d="M12 8 L13.1 10.3 L15.6 10.6 L13.7 12.3 L14.2 14.8 L12 13.6 L9.8 14.8 L10.3 12.3 L8.4 10.6 L10.9 10.3 Z" fill="currentColor" stroke-width="1.1"/>');
I.svc_park = svg('<path d="M12 21 V15.5 M9 21 H15"/><path d="M12 15.5 C8.2 15.5 5.8 12.8 6.5 9.4 C6.9 7 9 5 12 5 C15 5 17.1 7 17.5 9.4 C18.2 12.8 15.8 15.5 12 15.5 Z"/>');
I.svc_bus = svg('<path d="M5 17 V7 A2 2 0 0 1 7 5 H17 A2 2 0 0 1 19 7 V17 Z"/><path d="M5 11.2 H19 M7 17 V19.6 M17 17 V19.6 M8 14.2 H9.8 M14.2 14.2 H16"/>');
I.svc_ferry = svg('<path d="M3.5 15.2 L6 9.5 H18 L20.5 15.2 Z"/><path d="M7 9.5 V6.2 H13 V9.5 M9.8 6.2 V4.2"/><path d="M2.6 18.4 C4.1 17.1 5.6 17.1 7.1 18.4 C8.6 19.7 10.1 19.7 11.6 18.4 C13.1 17.1 14.6 17.1 16.1 18.4 C17.6 19.7 19.1 19.7 20.6 18.4"/>');
I.svc_metro = svg('<path d="M6 17 V7 A2 2 0 0 1 8 5 H16 A2 2 0 0 1 18 7 V17 Z"/><path d="M6 11.5 H18 M8.4 14.5 H9.8 M14.2 14.5 H15.6 M7.5 17 L5.5 20.5 M16.5 17 L18.5 20.5 M4 20.5 H20"/>');
I.svc_landmark = svg('<path d="M9.2 20 L10.2 9.2 H13.8 L14.8 20 M6.2 20 H17.8 M10.2 9.2 L12 4.6 L13.8 9.2 M12 4.6 V2.6 M11 13.6 H13 M10.8 16.8 H13.2"/>');
I.svc_power = svg('<path d="M13 3 L6.5 13.5 H11.5 L10.5 21 L17.5 10.5 H12.3 Z"/>');
I.svc_water = svg('<path d="M12 3.5 C9 8 5.5 11.8 5.5 15.3 A6.5 6.5 0 0 0 18.5 15.3 C18.5 11.8 15 8 12 3.5 Z"/><path d="M8.8 15.6 Q10.4 14.2 12 15.6 T15.2 15.6"/>');

// 地形改造
I.ter_up1 = svg('<path d="M12 16 V4.2 M7.6 8.6 L12 4.2 L16.4 8.6 M4 20 H20"/>');
I.ter_up3 = svg('<path d="M12 3.2 L17.4 9.8 H14.4 L12 6.8 L9.6 9.8 H6.6 Z"/><path d="M12 9.2 L19.2 16.6 H15.6 L12 12.6 L8.4 16.6 H4.8 Z"/><path d="M3 20.2 H21"/>');
I.ter_down1 = svg('<path d="M12 4.2 V16 M7.6 11.6 L12 16 L16.4 11.6 M4 20 H20"/>');
I.ter_down3 = svg('<path d="M3.5 6.8 H20.5 M7 6.8 L8.8 16.2 H15.2 L17 6.8"/><path d="M12 8.6 V13.2 M10.2 11.4 L12 13.4 L13.8 11.4"/>');
I.ter_water3 = svg('<path d="M3 8.8 C5 7.2 7 7.2 9 8.8 C11 10.4 13 10.4 15 8.8 C17 7.2 19 7.2 21 8.8 M3 13.6 C5 12 7 12 9 13.6 C11 15.2 13 15.2 15 13.6 C17 12 19 12 21 13.6 M5 18.6 C7 17.3 9 17.3 11 18.6 C13 19.9 15 19.9 17 18.6 C18 18 19 17.7 20 18"/>');
I.ter_flat3 = svg('<path d="M3.5 12 H20.5 M8 4.2 V8 M6 6.2 L8 8.2 L10 6.2 M16 19.8 V16 M14 17.8 L16 15.8 L18 17.8"/>');

// 公交线路
I.bus_finish = svg('<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3 L11 15.3 L16.2 9.5"/>');
I.bus_undo = svg('<path d="M4.2 8.2 H15.4 A5 5 0 0 1 15.4 18.2 H8.2"/><path d="M8.4 4.2 L4.2 8.2 L8.4 12.2"/>');
I.bus_clear = I.svc_garbage;
I.bus_hint = I.svc_bus;
I.bus_stop = svg('<path d="M12 11 V20.5 M8.2 20.5 H15.8"/><rect x="4.5" y="4.2" width="15" height="7" rx="1.6"/><path d="M7.8 7.7 H13 M7.8 9.5 H11"/>');
I.bus_add = svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 8 V16 M8 12 H16"/>');

// 工具栏
I.tool_none = svg('<path d="M5.5 3.5 L18.6 11.6 L12.4 12.6 L15.6 19.6 L12.8 20.8 L9.7 13.8 L5.5 17.4 Z"/>');
I.tool_road = buildRoadIcon(3);
I.tool_zone1 = svg('<path d="M3.6 11.8 L12 4.4 L20.4 11.8"/><path d="M6 10.8 V20 H18 V10.8 M10 20 V14.4 H14 V20"/>');
I.tool_zone2 = svg('<path d="M4 10 V20 H20 V10 M3.8 10 L6 4.5 H18 L20.2 10 Z"/><path d="M9.6 20 V14.6 H14.4 V20"/>');
I.tool_zone3 = I.ind_0;
I.tool_zone4 = svg('<path d="M5 20 V7 H12 V20 M12 20 V3.5 H19.5 V20 M8.5 10.4 H8.6 M8.5 13.8 H8.6 M15.2 7.2 H15.4 M15.2 10.8 H15.4 M15.2 14.4 H15.4 M3 20 H21"/>');
I.tool_power = I.svc_power;
I.tool_water = I.svc_water;
I.tool_service = I.svc_health;
I.tool_landmark = I.svc_landmark;
I.tool_busroute = I.svc_bus;
I.tool_terrain = svg('<path d="M2.5 19.5 L9 7 L13 13.5 L16 9.5 L21.5 19.5 Z"/><path d="M7.2 11.2 L8.6 13 L9.6 11.6"/>');
I.tool_expand = svg('<path d="M3 6.5 L9 4.5 L15 6.5 L21 4.5 V17 L15 19.5 L9 17.5 L3 19.5 Z"/><path d="M9 4.5 V17.5 M15 6.5 V19.5 M19.5 9 V14 M17 11.5 H22"/>');
I.tool_bulldoze = svg('<path d="M3 16.5 H19.2 L16.8 10.2 H11 V6.4 H5 V12.8 L3 14 Z"/><path d="M4.8 19.8 H17.4 M4.8 19.8 A1.7 1.7 0 1 0 8.2 19.8 A1.7 1.7 0 1 0 4.8 19.8 M13 19.8 A1.7 1.7 0 1 0 16.4 19.8 A1.7 1.7 0 1 0 13 19.8"/>');
I.tool_dock_more = svg('<path d="M6 14.4 L12 20 L18 14.4 M6 9.6 L12 4 L18 9.6"/>');

// 手机浮动按钮
I.fab_menu = svg('<path d="M4 6.5 H20 M4 12 H20 M4 17.5 H14"/>');
I.fab_undo = I.bus_undo;
I.fab_layers = svg('<path d="M12 3.5 L21 8.5 L12 13.5 L3 8.5 Z"/><path d="M3 12.5 L12 17.5 L21 12.5 M3 16.5 L12 21.5 L21 16.5"/>');
I.fab_stats = svg('<path d="M3 20 H21 M5 20 V13.2 H8.8 V20 M10.6 20 V9.4 H14.4 V20 M16.2 20 V5.4 H20 V20"/>');
I.fab_opts = svg('<path d="M4 7 H20 M4 12 H20 M4 17 H20"/><circle cx="9" cy="7" r="1.9" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="7.5" cy="17" r="1.9" fill="currentColor" stroke="none"/>');

export const ICON = I;
export function roadIcon(t) { return I['road_' + t] || I.tool_road; }
export function iconFor(key) { return I[key] || ''; }