// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'

const [command, ...paths] = Bun.argv.slice(2)
const read = (path: string) => readFileSync(path, 'utf8')
const index = 'draft/README.md'
const files = [...new Bun.Glob('draft/**/*.md').scanSync('.')].sort()
const topics = files.filter(file => file.startsWith('draft/topics/')).map(file => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\s*\n# ([^\n]+)/.exec(read(file))
  if (!match) throw Error(file + ' 缺少元数据或标题')
  const { group, summary, applies_to } = Bun.YAML.parse(match[1]) as Record<string, unknown>
  const title = match[2].trim()
  if (typeof group !== 'string' || typeof summary !== 'string' ||
      [group, summary, title].some(s => !s.trim() || /[|\n]/.test(s)) ||
      !Array.isArray(applies_to) || applies_to.some(p => typeof p !== 'string' || !p.trim()))
    throw Error(file + ' 主题字段无效')
  return { file, group, title, summary, targets: applies_to as string[] }
}).sort((a, b) => a.group.localeCompare(b.group, 'zh'))

if (command === 'affected' && paths.length) {
  for (const topic of topics) {
    if (paths.map(p => normalize(p)).some(p => p === topic.file ||
        topic.targets.some(t => p === t || p.startsWith(t + '/'))))
      console.log(topic.file, topic.summary)
  }
} else if (command === 'index' || command === 'check') {
  const table = [
    '<!-- topics:start -->', '',
    '| 分组 | 主题 | 何时读 |', '| --- | --- | --- |',
    ...topics.map(t => `| ${t.group} | [${t.title}](${t.file.slice(6)}) | ${t.summary} |`),
    '', '<!-- topics:end -->',
  ].join('\n')
  const source = read(index)
  const block = /<!-- topics:start -->[\s\S]*?<!-- topics:end -->/
  if (!block.test(source)) throw Error('缺少主题表标记')
  const updated = source.replace(block, () => table)
  if (command === 'index') writeFileSync(index, updated)
  else {
    if (updated !== source) throw Error('请运行 bun run draft index')
    for (const file of ['README.md', ...files]) {
      for (const [, url] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:|^#/i.test(url)) continue
        const target = join(dirname(file), decodeURIComponent(url.split('#')[0]))
        if (!existsSync(target)) throw Error(file + ' 断链 ' + url)
      }
    }
    console.log('索引与相对文件链接检查通过')
  }
} else {
  throw Error('bun run draft index | check | affected <path> ...')
}
