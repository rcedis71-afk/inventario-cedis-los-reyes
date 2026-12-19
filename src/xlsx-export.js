import ExcelJS from 'exceljs';

const RED = 'FFD0181C';
const WHITE = 'FFFFFFFF';

function paint(sheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: WHITE }, name: 'Calibri', size: 12 };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: RED } };
  header.alignment = { vertical: 'middle' };
  header.height = 22;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columnCount },
  };
}

function fileStamp(session) {
  const name = (session.name || 'CEDIS')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'CEDIS';
  return `Inventario_SuperMass_${name}_${session.date}.xlsx`;
}

function codeText(code) {
  return String(code || '').startsWith('SC-') ? '(sin código)' : code;
}

// Hojas "Para dar de alta" y "Detalle altas": artículos que no están en el sistema.
function addAltasSheets(workbook, { rows, lines }) {
  const altas = workbook.addWorksheet('Para dar de alta');
  altas.columns = [
    { header: 'CODIGO_BARRAS', key: 'code', width: 18 },
    { header: 'DESCRIPCION', key: 'description', width: 42 },
    { header: 'DEPARTAMENTO', key: 'department', width: 20 },
    { header: 'COSTO_UNITARIO', key: 'cost', width: 16 },
    { header: 'PIEZAS', key: 'qty', width: 12 },
    { header: 'CAJAS', key: 'boxes', width: 10 },
    { header: 'PIEZAS_POR_CAJA', key: 'ppb', width: 16 },
    { header: 'UNIDAD', key: 'unit', width: 10 },
    { header: 'CAPTURAS', key: 'captures', width: 11 },
    { header: 'ZONAS', key: 'zones', width: 28 },
    { header: 'PARTICIPANTES', key: 'participants', width: 28 },
    { header: 'NOTAS', key: 'notes', width: 36 },
    { header: 'OTRAS_DESCRIPCIONES', key: 'other', width: 36 },
    { header: 'REPETIDO', key: 'conflict', width: 11 },
    { header: 'ULTIMA_CAPTURA', key: 'last', width: 22 },
  ];
  const active = lines.filter((line) => line.unknown && line.status === 'active');
  for (const row of rows.filter((item) => item.unknown)) {
    const mine = active.filter((line) => line.articleCode === row.code);
    const ppb = [...new Set(mine.filter((line) => line.piecesPerBox).map((line) => line.piecesPerBox))];
    const last = mine.map((line) => line.capturedAt).sort().pop() || '';
    const added = altas.addRow({
      code: codeText(row.code),
      description: row.description,
      department: (row.departments || []).join(' | '),
      cost: row.costs?.length ? row.costs[0] : '',
      qty: row.qty,
      boxes: row.boxes || '',
      ppb: ppb.join(', '),
      unit: row.boxes ? 'CAJAS' : 'PIEZAS',
      captures: row.captures,
      zones: row.zones.join(', '),
      participants: row.participants.map((person) => person.name).join(', '),
      notes: [
        ...(row.notes || []),
        ...(row.costs?.length > 1 ? [`Costos distintos: ${row.costs.map((c) => `$${c.toFixed(2)}`).join(', ')}`] : []),
      ].join(' | '),
      other: (row.descriptions || []).filter((text) => text !== row.description).join(' | '),
      conflict: row.conflict ? 'SI' : '',
      last,
    });
    added.getCell('code').numFmt = '@';
    if (row.costs?.length) added.getCell('cost').numFmt = '"$"#,##0.00';
  }
  paint(altas);

  const detail = workbook.addWorksheet('Detalle altas');
  detail.columns = [
    { header: 'PARTICIPANTE', key: 'participant', width: 20 },
    { header: 'CODIGO_BARRAS', key: 'code', width: 18 },
    { header: 'DESCRIPCION', key: 'description', width: 42 },
    { header: 'DEPARTAMENTO', key: 'department', width: 20 },
    { header: 'COSTO_UNITARIO', key: 'cost', width: 16 },
    { header: 'ZONA', key: 'zone', width: 20 },
    { header: 'PIEZAS', key: 'qty', width: 12 },
    { header: 'CAJAS', key: 'boxes', width: 10 },
    { header: 'PIEZAS_POR_CAJA', key: 'ppb', width: 16 },
    { header: 'MODO', key: 'mode', width: 12 },
    { header: 'NOTA', key: 'note', width: 32 },
    { header: 'ESTADO', key: 'status', width: 12 },
    { header: 'MOTIVO', key: 'reason', width: 28 },
    { header: 'FECHA_CAPTURA', key: 'captured', width: 22 },
    { header: 'ID', key: 'id', width: 38 },
  ];
  for (const line of lines.filter((item) => item.unknown)) {
    const added = detail.addRow({
      participant: line.participantName,
      code: codeText(line.articleCode),
      description: line.description,
      department: line.department || '',
      cost: line.unitCost == null ? '' : line.unitCost,
      zone: line.zone,
      qty: line.qty,
      boxes: line.qtyBoxes,
      ppb: line.piecesPerBox,
      mode: line.inputMode,
      note: line.note || '',
      status: line.status === 'void' ? 'ANULADA' : 'ACTIVA',
      reason: line.voidReason || '',
      captured: line.capturedAt,
      id: line.id,
    });
    added.getCell('code').numFmt = '@';
    if (line.unitCost != null) added.getCell('cost').numFmt = '"$"#,##0.00';
  }
  paint(detail);
}

export async function buildAltasWorkbook({ session, rows, lines }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Inventario Super Mass – CEDIS Los Reyes';
  workbook.created = new Date();
  addAltasSheets(workbook, { rows, lines });
  const buffer = await workbook.xlsx.writeBuffer();
  return { filename: fileStamp(session).replace('Inventario_SuperMass_', 'Para_dar_de_alta_'), buffer: Buffer.from(buffer) };
}

export async function buildWorkbook({ session, rows: allRows, lines: allLines, conflicts: allConflicts, uncounted }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Inventario Super Mass – CEDIS Los Reyes';
  workbook.created = new Date();
  // Consolidado, Detalle y Repetidos solo llevan artículos del catálogo.
  // Lo que no está en el sistema va aparte, en "Para dar de alta".
  const rows = allRows.filter((row) => !row.unknown);
  const lines = allLines.filter((line) => !line.unknown);
  const conflicts = allConflicts.filter((conflict) => !allRows.some((row) => row.code === conflict.code && row.unknown));

  const consolidated = workbook.addWorksheet('Consolidado');
  consolidated.columns = [
    { header: 'ARTICULO', key: 'code', width: 18 },
    { header: 'DESCRIPCION', key: 'description', width: 42 },
    { header: 'LINEA', key: 'line', width: 18 },
    { header: 'UNIDAD', key: 'unit', width: 10 },
    { header: 'EXISTENCIA_SISTEMA', key: 'systemQty', width: 20 },
    { header: 'CONTEO', key: 'qty', width: 12 },
    { header: 'DIFERENCIA', key: 'difference', width: 14 },
    { header: 'ZONAS', key: 'zones', width: 28 },
    { header: 'PARTICIPANTES', key: 'participants', width: 28 },
    { header: 'CONFLICTO', key: 'conflict', width: 12 },
  ];
  for (const row of rows) {
    const added = consolidated.addRow({
      code: row.code,
      description: row.description,
      line: row.line,
      unit: row.unit,
      systemQty: row.systemQty,
      qty: row.qty,
      difference: row.difference,
      zones: row.zones.join(', '),
      participants: row.participants.map((person) => person.name).join(', '),
      conflict: row.conflict ? 'SI' : '',
    });
    if (row.difference != null && row.difference < 0) {
      added.getCell('difference').font = { color: { argb: RED } };
    }
    if (row.conflict) added.getCell('conflict').font = { bold: true, color: { argb: RED } };
  }
  paint(consolidated);

  const detail = workbook.addWorksheet('Detalle');
  detail.columns = [
    { header: 'PARTICIPANTE', key: 'participant', width: 20 },
    { header: 'ARTICULO', key: 'code', width: 18 },
    { header: 'DESCRIPCION', key: 'description', width: 42 },
    { header: 'LINEA', key: 'line', width: 18 },
    { header: 'UNIDAD', key: 'unit', width: 10 },
    { header: 'ZONA', key: 'zone', width: 20 },
    { header: 'CANTIDAD', key: 'qty', width: 12 },
    { header: 'CAJAS', key: 'boxes', width: 10 },
    { header: 'PIEZAS_POR_CAJA', key: 'ppb', width: 18 },
    { header: 'MODO', key: 'mode', width: 12 },
    { header: 'ESTADO', key: 'status', width: 12 },
    { header: 'MOTIVO', key: 'reason', width: 28 },
    { header: 'FECHA_CAPTURA', key: 'captured', width: 22 },
    { header: 'ID', key: 'id', width: 38 },
  ];
  for (const line of lines) {
    detail.addRow({
      participant: line.participantName,
      code: line.articleCode,
      description: line.description,
      line: line.lineName,
      unit: line.unit,
      zone: line.zone,
      qty: line.qty,
      boxes: line.qtyBoxes,
      ppb: line.piecesPerBox,
      mode: line.inputMode,
      status: line.status === 'void' ? 'ANULADA' : 'ACTIVA',
      reason: line.voidReason || '',
      captured: line.capturedAt,
      id: line.id,
    });
  }
  paint(detail);

  const clashes = workbook.addWorksheet('Repetidos');
  clashes.columns = [
    { header: 'ARTICULO', key: 'code', width: 18 },
    { header: 'DESCRIPCION', key: 'description', width: 42 },
    { header: 'ZONA', key: 'zone', width: 20 },
    { header: 'PARTICIPANTE', key: 'participant', width: 20 },
    { header: 'CANTIDAD', key: 'qty', width: 12 },
  ];
  for (const conflict of conflicts) {
    for (const person of conflict.participants) {
      clashes.addRow({
        code: conflict.code,
        description: conflict.description,
        zone: conflict.zone,
        participant: person.name,
        qty: person.qty,
      });
    }
  }
  paint(clashes);

  const missing = workbook.addWorksheet('Sin contar');
  missing.columns = [
    { header: 'ARTICULO', key: 'code', width: 18 },
    { header: 'DESCRIPCION', key: 'description', width: 42 },
    { header: 'LINEA', key: 'line', width: 18 },
    { header: 'UNIDAD', key: 'unit', width: 10 },
    { header: 'EXISTENCIA_SISTEMA', key: 'systemQty', width: 20 },
  ];
  for (const article of uncounted) {
    missing.addRow({
      code: article.code,
      description: article.description,
      line: article.line,
      unit: article.unit,
      systemQty: article.systemQty,
    });
  }
  paint(missing);

  addAltasSheets(workbook, { rows: allRows, lines: allLines });

  const buffer = await workbook.xlsx.writeBuffer();
  return { filename: fileStamp(session), buffer: Buffer.from(buffer) };
}
