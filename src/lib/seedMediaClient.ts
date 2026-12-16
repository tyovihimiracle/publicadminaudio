import { SEED_COURSES_BY_LEVEL } from './defaultCatalog.ts';

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i) & 0xff);
  }
}

export function buildSeedAudioBlob(
  durationSeconds: number,
  baseFreqHz: number
): Blob {
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const totalSamples = Math.max(1, Math.floor(sampleRate * durationSeconds));
  const dataSize = totalSamples * numChannels * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
  view.setUint16(32, numChannels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const scaleIntervals = [1, 1.125, 1.25, 1.5, 1.333, 1.125];
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const phraseIndex = Math.floor(t / 2.5) % scaleIntervals.length;
    const localT = t % 2.5;
    const envelope =
      Math.min(1, localT / 0.12) * Math.exp(-localT * 0.85) * 0.45 + 0.12;
    const fadeInOut =
      Math.min(1, t / 0.3) *
      Math.min(1, Math.max(0, (durationSeconds - t) / 0.5));
    const f1 = baseFreqHz * scaleIntervals[phraseIndex];
    const f2 = f1 * 1.5;
    const sample =
      (Math.sin(2 * Math.PI * f1 * t) * 0.65 +
        Math.sin(2 * Math.PI * f2 * t) * 0.25 +
        Math.sin(2 * Math.PI * (f1 * 0.5) * t) * 0.2) *
      envelope *
      fadeInOut;
    const intSample = Math.max(-32767, Math.min(32767, Math.floor(sample * 11000)));
    view.setInt16(44 + i * 2, intSample, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function escapePdfText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

export function buildSeedPdfBlob(
  title: string,
  subtitle: string,
  lines: string[]
): Blob {
  const encoder = new TextEncoder();
  const streamCommands: string[] = [
    'BT',
    '/F1 18 Tf',
    '54 740 Td',
    `(${escapePdfText(title)}) Tj`,
    '0 -22 Td',
    '/F1 11 Tf',
    `(${escapePdfText(subtitle)}) Tj`,
    '0 -28 Td',
    '/F1 10 Tf',
  ];

  for (const line of lines) {
    streamCommands.push(`(${escapePdfText(line)}) Tj`);
    streamCommands.push('0 -16 Td');
  }
  streamCommands.push('ET');
  const streamContent = streamCommands.join('\n');
  const streamBytes = encoder.encode(streamContent);

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(encoder.encode(pdf).length);
    pdf += obj;
  }
  const xrefPos = encoder.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return new Blob([encoder.encode(pdf)], { type: 'application/pdf' });
}

export function getSeedLectureAudioBlob(meta: {
  academicLevel: string;
  courseCode: string;
  topicOrder: number;
  durationSeconds: number;
}): Blob {
  const templates = SEED_COURSES_BY_LEVEL[meta.academicLevel] || [];
  const courseTpl = templates.find(
    (c) => c.courseCode.toUpperCase() === meta.courseCode.toUpperCase()
  );
  const topicTpl = courseTpl?.topics[Math.max(0, meta.topicOrder - 1)];
  const freqHz = topicTpl?.freqHz || 293.66;
  const dur = meta.durationSeconds || topicTpl?.durationSeconds || 30;
  return buildSeedAudioBlob(dur, freqHz);
}

export function getSeedPdfBlobForMaterial(meta: {
  title: string;
  academicLevel: string;
  semesterNumber: number;
  category: string;
}): Blob {
  return buildSeedPdfBlob(
    meta.title,
    `${meta.academicLevel} - ${meta.semesterNumber === 1 ? 'First' : 'Second'} Semester`,
    [
      `Category: ${meta.category}`,
      'Prepared for the Public Admin Lecture curriculum.',
      'Review alongside the corresponding audio and video lecture topics.',
    ]
  );
}
