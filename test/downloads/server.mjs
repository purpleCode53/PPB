// Local downloads for trying PPB's download history (README "다운로드").
//
//   node test/downloads/server.mjs        # http://localhost:8767/
//
// /small.txt     a small text file
// /slow.bin      2 MB sent slowly over ~8 s (progress, cancel)
// /broken.bin    stops partway and drops the connection (failure); 다시 시도 after 4 s succeeds
// /run.sh        a shell script (executable: "열기" asks first)
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT || 8767)
// /broken.bin fails for a few seconds after a first try (Chromium resumes dropped downloads by
// itself a few times, so one failure isn't enough), then works: 다시 시도 succeeds after that.
const FAIL_MS = 4000
let failUntil = 0

const attachment = (res, name, type, length) =>
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${name}"`,
    ...(length !== undefined ? { 'Content-Length': String(length) } : {})
  })

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  console.log(new Date().toISOString().slice(11, 19), req.method, url.pathname)
  switch (url.pathname) {
    case '/small.txt': {
      const body = 'PPB 다운로드 테스트\n'.repeat(50)
      attachment(res, 'small.txt', 'text/plain; charset=utf-8', Buffer.byteLength(body))
      return res.end(body)
    }
    case '/slow.bin': {
      const total = 2 * 1024 * 1024
      const chunk = Buffer.alloc(64 * 1024, 7)
      attachment(res, 'slow.bin', 'application/octet-stream', total)
      let sent = 0
      const timer = setInterval(() => {
        if (res.destroyed) return clearInterval(timer)
        res.write(chunk)
        sent += chunk.length
        if (sent >= total) {
          clearInterval(timer)
          res.end()
        }
      }, 250)
      req.on('close', () => clearInterval(timer))
      return
    }
    case '/broken.bin': {
      const now = Date.now()
      // A new round: the last one ended (or never began) a while ago.
      if (now > failUntil + 30000) failUntil = now + FAIL_MS
      const total = 512 * 1024
      attachment(res, 'broken.bin', 'application/octet-stream', total)
      if (now > failUntil) {
        failUntil = 0
        return res.end(Buffer.alloc(total, 1))
      }
      res.write(Buffer.alloc(total / 4, 1))
      return setTimeout(() => res.destroy(), 300)
    }
    case '/run.sh': {
      const body = '#!/bin/sh\necho "PPB 다운로드 테스트 스크립트"\n'
      attachment(res, 'run.sh', 'application/x-sh', Buffer.byteLength(body))
      return res.end(body)
    }
    default:
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(`<!doctype html><meta charset="utf-8"><title>PPB 다운로드 테스트</title>
<h1>PPB 다운로드 테스트</h1><ul>
<li><a href="/small.txt">small.txt</a> 작은 파일</li>
<li><a href="/slow.bin">slow.bin</a> 2MB, 약 8초 (진행률·취소)</li>
<li><a href="/broken.bin">broken.bin</a> 처음엔 중간에 끊김, 다시 시도하면 성공</li>
<li><a href="/run.sh">run.sh</a> 실행형 파일 (열기 전에 확인)</li>
</ul>`)
  }
})

server.listen(PORT, () => console.log(`http://localhost:${PORT}/`))
