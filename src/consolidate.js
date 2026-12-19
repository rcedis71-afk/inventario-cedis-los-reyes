import { normZone, round3 } from '../public/js/text.js';

function articleMap(articles) {
  if (articles instanceof Map) return articles;
  return new Map((articles || []).map((article) => [article.code, article]));
}

export function consolidate(lines, articles) {
  const byCode = articleMap(articles);
  const groups = new Map();
  const zoneGroups = new Map();

  for (const line of lines || []) {
    if (line.status !== 'active') continue;
    const article = byCode.get(line.articleCode);
    let group = groups.get(line.articleCode);
    if (!group) {
      group = {
        code: line.articleCode,
        description: article?.description || line.description,
        line: article?.line || line.lineName || '',
        unit: article?.unit || line.unit || '',
        systemQty: article && article.systemQty != null ? Number(article.systemQty) : null,
        unknown: !article,
        qty: 0,
        zones: [],
        zoneKeys: new Set(),
        participants: new Map(),
        captures: 0,
        boxes: 0,
        notes: [],
        descriptions: [],
        departments: [],
        costs: [],
      };
      groups.set(line.articleCode, group);
    }
    if (line.qtyBoxes) group.boxes = round3(group.boxes + Number(line.qtyBoxes));
    if (line.note && !group.notes.includes(line.note)) group.notes.push(line.note);
    if (line.description && !group.descriptions.includes(line.description)) group.descriptions.push(line.description);
    if (line.department && !group.departments.includes(line.department)) group.departments.push(line.department);
    if (line.unitCost != null && !group.costs.includes(line.unitCost)) group.costs.push(line.unitCost);
    group.qty = round3(group.qty + Number(line.qty || 0));
    group.captures += 1;
    const zoneKey = normZone(line.zone);
    if (!group.zoneKeys.has(zoneKey)) {
      group.zoneKeys.add(zoneKey);
      group.zones.push(line.zone);
    }
    const person = group.participants.get(line.participantId) || {
      id: line.participantId,
      name: line.participantName || 'Sin nombre',
      qty: 0,
    };
    person.qty = round3(person.qty + Number(line.qty || 0));
    group.participants.set(line.participantId, person);

    const zoneId = `${line.articleCode}|${zoneKey}`;
    let zone = zoneGroups.get(zoneId);
    if (!zone) {
      zone = {
        code: line.articleCode,
        description: group.description,
        zone: line.zone,
        zoneKey,
        people: new Map(),
      };
      zoneGroups.set(zoneId, zone);
    }
    const counter = zone.people.get(line.participantId) || {
      id: line.participantId,
      name: line.participantName || 'Sin nombre',
      qty: 0,
      lines: [],
    };
    counter.qty = round3(counter.qty + Number(line.qty || 0));
    counter.lines.push({ id: line.id, qty: Number(line.qty) });
    zone.people.set(line.participantId, counter);
  }

  const conflicts = [];
  const conflictCodes = new Map();
  for (const zone of zoneGroups.values()) {
    if (zone.people.size < 2) continue;
    const participants = [...zone.people.values()];
    conflicts.push({
      code: zone.code,
      description: zone.description,
      zone: zone.zone,
      participants,
    });
    const zones = conflictCodes.get(zone.code) || [];
    zones.push(zone.zone);
    conflictCodes.set(zone.code, zones);
  }
  conflicts.sort((a, b) => a.description.localeCompare(b.description, 'es') || a.zone.localeCompare(b.zone, 'es'));

  const rows = [...groups.values()].map((group) => ({
    code: group.code,
    description: group.description,
    line: group.line,
    unit: group.unit,
    systemQty: group.systemQty,
    unknown: group.unknown,
    qty: round3(group.qty),
    difference: group.systemQty == null ? null : round3(group.qty - group.systemQty),
    zones: group.zones,
    participants: [...group.participants.values()],
    captures: group.captures,
    boxes: group.boxes,
    notes: group.notes,
    descriptions: group.descriptions,
    departments: group.departments,
    costs: group.costs,
    noCode: String(group.code).startsWith('SC-'),
    displayCode: String(group.code).startsWith('SC-') ? '' : group.code,
    conflict: conflictCodes.has(group.code),
    conflictZones: conflictCodes.get(group.code) || [],
  })).sort((a, b) => a.description.localeCompare(b.description, 'es'));

  return { rows, conflicts };
}

export function uncountedArticles(articles, lines) {
  const counted = new Set();
  for (const line of lines || []) {
    if (line.status === 'active' && !line.unknown) counted.add(line.articleCode);
  }
  return (articles || []).filter((article) => !counted.has(article.code));
}

export function progressOf(articles, lines, conflicts) {
  const counted = new Set();
  let activeLines = 0;
  let voidLines = 0;
  let unknownLines = 0;
  for (const line of lines || []) {
    if (line.status === 'void') {
      voidLines += 1;
      continue;
    }
    if (line.status !== 'active') continue;
    activeLines += 1;
    if (line.unknown) unknownLines += 1;
    else counted.add(line.articleCode);
  }
  let articlesCounted = 0;
  for (const article of articles || []) if (counted.has(article.code)) articlesCounted += 1;
  const total = (articles || []).length;
  return {
    articlesTotal: total,
    articlesCounted,
    percent: total ? Math.round((articlesCounted / total) * 1000) / 10 : 0,
    activeLines,
    voidLines,
    unknownLines,
    conflicts: (conflicts || []).length,
  };
}
