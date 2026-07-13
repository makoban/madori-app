// 家具・家電カタログ（実寸の目安、単位: mm）
// w=幅, d=奥行, h=高さ。front:true の家具は正面方向を持つ（矢印表示・前方スペース判定に使用）
export const CATALOG = [
  { key:'fridge',   label:'冷蔵庫(450L)',       w:650,  d:700,  h:1820, color:'#aebfc9', kind:'fridge',  front:true,  frontNeed:900 },
  { key:'washer',   label:'洗濯機(縦型)',       w:600,  d:650,  h:1050, color:'#e3ecf1', kind:'washer',  front:true,  frontNeed:600 },
  { key:'tv55',     label:'テレビ55型+台',      w:1500, d:420,  h:1230, color:'#454b54', kind:'tv',      front:true,  screenH:680 },
  { key:'tv43',     label:'テレビ43型+台',      w:1200, d:420,  h:1050, color:'#454b54', kind:'tv',      front:true,  screenH:540 },
  { key:'bedS',     label:'シングルベッド',     w:970,  d:1950, h:450,  color:'#cdb896', kind:'bed' },
  { key:'bedSD',    label:'セミダブルベッド',   w:1200, d:1950, h:450,  color:'#cdb896', kind:'bed' },
  { key:'bedD',     label:'ダブルベッド',       w:1400, d:1950, h:450,  color:'#cdb896', kind:'bed' },
  { key:'tableD',   label:'ダイニングテーブル', w:1350, d:800,  h:720,  color:'#b98d5f', kind:'table' },
  { key:'chair',    label:'椅子',              w:450,  d:500,  h:800,  color:'#c9a36f', kind:'chair',   front:true },
  { key:'sofa',     label:'ソファ(2人掛け)',    w:1600, d:850,  h:800,  color:'#8fa3b8', kind:'sofa',    front:true },
  { key:'lowtable', label:'ローテーブル',       w:1000, d:500,  h:400,  color:'#c8a26e', kind:'lowtable' },
  { key:'desk',     label:'デスク',            w:1200, d:600,  h:720,  color:'#a9856a', kind:'desk',    front:true },
  { key:'shelf',    label:'収納棚',            w:900,  d:400,  h:1800, color:'#9c8468', kind:'shelf',   front:true,  frontNeed:600 },
  { key:'kitchen',  label:'キッチン(I型)',      w:2100, d:650,  h:850,  color:'#dde3e6', kind:'kitchen', front:true,  frontNeed:900 },
];

export const CATALOG_MAP = Object.fromEntries(CATALOG.map(c => [c.key, c]));
