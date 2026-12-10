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

export async function buildWorkbook({ session, rows, lines, conflicts, uncounted }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Inventario Super Mass – CEDIS Los Reyes';
  workbook.created = new Date();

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

  const buffer = await workbook.xlsx.writeBuffer();
  return { filename: fileStamp(session), buffer: Buffer.from(buffer) };
}
