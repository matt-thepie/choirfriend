import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeS3 } from './fake-s3.ts';

const s3 = await startFakeS3();
const dir = mkdtempSync(join(tmpdir(), 'choirfriend-sheet-'));

// Stands in for MuseScore: writes whichever format the output name asks for.
const mscore = join(dir, 'mscore.sh');
writeFileSync(
  mscore,
  `#!/bin/bash
out="$2"
case "$out" in
  *.pdf) printf '%%PDF-1.4 from %s' "$(wc -c < "$3" | tr -d ' ')" > "$out" ;;
  *) echo '<score-partwise><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1"><measure number="1"><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>' > "$out" ;;
esac
`,
);
chmodSync(mscore, 0o755);

process.env.DATABASE_FILE = join(dir, 'test.db');
process.env.SESSION_SECRET = 'test-only-secret';
process.env.NODE_ENV = 'test';
process.env.MSCORE_COMMAND = mscore;
process.env.B2_KEY_ID = 'public-key';
process.env.B2_APPLICATION_KEY = 'public-secret';
process.env.B2_BUCKET = 'shared';
process.env.B2_ENDPOINT = s3.endpoint;
process.env.B2_REGION = 'eu-test-1';
process.env.B2_KEY_PREFIX = 'music/';
process.env.B2_PUBLIC_BASE_URL = 'https://cdn.example.test';
process.env.B2_MUSIC_BUCKET = 'private';
process.env.B2_MUSIC_KEY_ID = 'music-key';
process.env.B2_MUSIC_APPLICATION_KEY = 'music-secret';

const { createFile, createPiece, deleteFileRow, getGeneratedPdfFor, getPieceWithFiles, replaceFileStorage } =
  await import('../src/db/pieces.ts');
const { getRendition } = await import('../src/db/renditions.ts');
const { getObject, putObject } = await import('../src/storage/b2.ts');
const { queueRendition, renditionsIdle } = await import('../src/scores/render.ts');

async function addScore(pieceId: number, filename: string, body: string) {
  const key = `pieces/${pieceId}/files/${Math.random().toString(36).slice(2)}/${filename}`;
  await putObject({ store: 'music', unprefixedKey: key, body: Buffer.from(body), contentType: 'application/octet-stream' });
  return { key, file: createFile({ pieceId, kind: 'score', storage: 'b2', storageKey: key, filename }) };
}
const pdfs = (pieceId: number) => getPieceWithFiles(pieceId)!.files.filter((f) => f.kind === 'pdf');

test('a MuseScore upload gets its sheet music PDF, replaced in place with the score', async () => {
  const piece = createPiece({ title: 'Sure' });
  const { file } = await addScore(piece.id, 'Sure.mscx', '<museScore/>');
  queueRendition(file.id);
  await renditionsIdle();

  assert.equal(getRendition(file.id)!.status, 'ready');
  const first = getGeneratedPdfFor(file.id)!;
  assert.equal(first.filename, 'Sure.pdf');
  assert.equal(first.mime_type, 'application/pdf');
  assert.equal(pdfs(piece.id).length, 1);
  assert.match(Buffer.from(await getObject('music', first.storage_key)).toString(), /^%PDF-1\.4 from 12$/);

  const next = await addScore(piece.id, 'Sure v2.mscx', '<museScore>longer</museScore>');
  deleteFileRow(next.file.id);
  replaceFileStorage(file.id, { storage: 'b2', storageKey: next.key, filename: 'Sure v2.mscx' });
  queueRendition(file.id);
  await renditionsIdle();

  const second = getGeneratedPdfFor(file.id)!;
  assert.equal(second.id, first.id, 'same file row, so annotations stay attached');
  assert.equal(second.filename, 'Sure v2.pdf');
  assert.notEqual(second.storage_key, first.storage_key);
  assert.equal(pdfs(piece.id).length, 1);
  await assert.rejects(getObject('music', first.storage_key), 'the old PDF is removed from storage');

  deleteFileRow(file.id);
  assert.equal(pdfs(piece.id).length, 1, 'the PDF outlives its score');
});

test('no PDF is made when the piece already has uploaded sheet music, or for MusicXML', async () => {
  const withPdf = createPiece({ title: 'Has a PDF' });
  createFile({ pieceId: withPdf.id, kind: 'pdf', storage: 'b2', storageKey: `pieces/${withPdf.id}/files/x/a.pdf`, filename: 'a.pdf' });
  const a = await addScore(withPdf.id, 'a.mscx', '<museScore/>');

  const xml = createPiece({ title: 'MusicXML' });
  const b = await addScore(xml.id, 'b.musicxml', '<score-partwise/>');

  queueRendition(a.file.id);
  queueRendition(b.file.id);
  await renditionsIdle();

  assert.equal(getRendition(a.file.id)!.status, 'ready');
  assert.equal(getRendition(b.file.id)!.status, 'ready');
  assert.equal(pdfs(withPdf.id).length, 1);
  assert.equal(getGeneratedPdfFor(a.file.id), null);
  assert.equal(pdfs(xml.id).length, 0);
});

test.after(() => s3.close());
