// Netlify Function 连通性探测：确认 zip 部署里的函数能被识别
export const handler = async () => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ ok: true, node: process.version, now: Date.now() }),
});
