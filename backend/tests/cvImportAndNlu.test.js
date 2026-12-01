'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');

const {
  importCvFile,
  extractTextFromDocxBuffer,
  mapForeignJsonToCvUpdates,
  extractCvFromPlainTextFallback
} = require('../src/services/cvImportService');
const { buildEditorAgentPrompt, processCvEditorAgent } = require('../src/services/cvEditorAgentService');

test('AI Agent prompt hướng dẫn suy luận ngôn ngữ tự nhiên và trả đúng schema CV', () => {
  const prompt = buildEditorAgentPrompt('Mình từng thực tập Security ở Viettel 3 tháng', {}, []);
  assert.match(prompt, /từng thực tập Security ở Viettel/);
  assert.match(prompt, /updates/);
  assert.match(prompt, /fieldOfStudy/);
  assert.match(prompt, /current.*true/i);
  assert.match(prompt, /KHÔNG bịa|không bịa/i);
});

test('Hết hạn mức AI vẫn trò chuyện tự nhiên, nhưng yêu cầu sửa CV thì báo lỗi rõ ràng', async () => {
  const quotaBlocked = () => ({ allowed: false, limit: 25 });
  const chat = await processCvEditorAgent(
    { message: 'Chào bạn, CV mình ổn chưa?', cvData: {} },
    { canUseLlm: quotaBlocked }
  );
  assert.equal(chat.status, 200);
  assert.deepEqual(chat.body.updates, {});
  assert.ok(chat.body.reply.length > 10);

  const edit = await processCvEditorAgent(
    { message: 'Em muốn mô tả kinh nghiệm hay hơn, bạn tự viết giúp em nhé', cvData: {} },
    { canUseLlm: quotaBlocked }
  );
  assert.equal(edit.status, 429);
  assert.equal(edit.body.code, 'AGENT_DAILY_QUOTA');
});

test('Docx reader lấy được text từ word/document.xml', () => {
  const zip = new AdmZip();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>Nguyen Van A - Frontend Developer</w:t></w:r></w:p>
<w:p><w:r><w:t>Email: nguyen@example.com</w:t></w:r></w:p>
<w:p><w:r><w:t>Ky nang: React, Node.js</w:t></w:r></w:p>
</w:body></w:document>`;
  zip.addFile('word/document.xml', Buffer.from(xml, 'utf8'));
  const text = extractTextFromDocxBuffer(zip.toBuffer());
  assert.match(text, /Nguyen Van A/);
  assert.match(text, /nguyen@example.com/);
  assert.match(text, /React/);
});

test('Fallback text trích xuất email, phone, kỹ năng từ CV dạng plain text', () => {
  const text = 'Nguyen Van A\nFrontend Developer\nnguyen@example.com\n0987654321\nKy nang: React, Node.js, SQL\nMuc tieu: Phat trien ung dung web.';
  const updates = extractCvFromPlainTextFallback(text);
  assert.equal(updates.profile.email, 'nguyen@example.com');
  assert.equal(updates.profile.phone, '0987654321');
  assert.ok(updates.skills.some((s) => s.name === 'React'));
  assert.ok(updates.objective.includes('Phat trien'));
});

test('importCvFile (không dùng AI) trả schema đã sanitize cho file TXT', async () => {
  const text = 'Nguyen Van A\nFrontend Developer\nnguyen@example.com\n0987654321\nKy nang: React, Node.js\nHoc tai: Dai hoc Bach khoa\nMuc tieu: Tim vi tri Frontend Developer.';
  const result = await importCvFile({
    fileName: 'cv.txt',
    fileMimeType: 'text/plain',
    fileBase64: Buffer.from(text, 'utf8').toString('base64'),
    useAi: false
  });
  assert.equal(result.sourceType, 'text-fallback');
  assert.equal(result.usedAi, false);
  assert.equal(result.updates.profile.email, 'nguyen@example.com');
  assert.ok(Array.isArray(result.updates.skills));
  assert.ok(Array.isArray(result.updates.education));
  assert.ok(Array.isArray(result.updates.experience));
});

test('JSON Resume được map sang schema của ConnectCV', () => {
  const mapped = mapForeignJsonToCvUpdates({
    basics: { name: 'Tran Thi B', label: 'Data Analyst', email: 'b@example.com', summary: 'Phan tich du lieu' },
    work: [{ position: 'Data Analyst', company: 'ABC', startDate: '2022', highlights: ['Xay dung dashboard'] }],
    education: [{ institution: 'UEH', degree: 'Cu nhan', area: 'Thong ke' }],
    skills: [{ name: 'SQL' }, { name: 'Power BI' }]
  });
  assert.equal(mapped.profile.fullName, 'Tran Thi B');
  assert.equal(mapped.experience[0].company, 'ABC');
  assert.equal(mapped.education[0].school, 'UEH');
  assert.deepEqual(mapped.skills.map((s) => s.name), ['SQL', 'Power BI']);
});

test('Định dạng file không được hỗ trợ bị từ chối rõ ràng', async () => {
  await assert.rejects(
    () => importCvFile({ fileName: 'cv.doc', fileBase64: Buffer.from('x').toString('base64'), useAi: false }),
    /Định dạng file chưa được hỗ trợ/
  );
});
