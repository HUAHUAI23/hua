import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { expect, it } from 'vitest'
import { writtenDirectory } from '../src/written-directory.ts'

const F = '/tmp/films'

it.each([
  ['单独一行', `剧本如下\n${F}/snow\n第一场`, `${F}/snow`],
  ['末尾分隔符', `放到 ${F}/snow/ 里`, `${F}/snow`],
  ['助手补上末尾分隔符', `放到 ${F}/snow`, `${F}/snow/`],
  ['紧跟中文逗号', `放到 ${F}/snow，然后开始`, `${F}/snow`],
  ['紧跟中文句号', `放到${F}/snow。`, `${F}/snow`],
  ['在中文括号中', `（目录：${F}/snow）`, `${F}/snow`],
  ['紧跟英文句号', `放到 ${F}/snow.`, `${F}/snow`],
  ['隔空格接续', `放到 ${F}/snow 里面，开始`, `${F}/snow`],
  ['两个路径取其一', `${F}/a 或 ${F}/b`, `${F}/b`],
  ['两个路径取前者', `${F}/a 和 ${F}/b`, `${F}/a`],
  ['中文目录名', `放到 ${F}/雪线，开始`, `${F}/雪线`],
  ['书名号目录名', `放到 ${F}/《雪线》，开始`, `${F}/《雪线》`],
  ['上级目录带空格', `放到 /tmp/My Films/snow，开始`, '/tmp/My Films/snow'],
  ['末段带空格', `放到 ${F}/Snow Line (1)，开始`, `${F}/Snow Line (1)`],
  ['带撇号', `放到 ${F}/Bob's Film`, `${F}/Bob's Film`],
  ['引号中带空格', `放到“${F}/Snow Line”里`, `${F}/Snow Line`],
  ['英文引号中带撇号', `放到 '${F}/Bob's Film'里`, `${F}/Bob's Film`],
  ['引号中带标点', `放到「${F}/雪线，第一季」里`, `${F}/雪线，第一季`],
  ['整句在引号中', `他说"放到 ${F}/snow"`, `${F}/snow`],
  ['主目录', '放到 ~/films/snow，开始', '~/films/snow'],
  ['助手展开主目录', '放到 ~/films/snow，开始', `${homedir()}/films/snow`],
  ['网址之后另有路径', `参考 https://example.com/a，放到 ${F}/snow`, `${F}/snow`],
])('接受用户写出的完整路径：%s', (_name, said, directory) => {
  expect(writtenDirectory(['你好', said], directory, posix)).toEqual({
    path: directory.replace(/^~/u, homedir()).replace(/\/$/u, ''),
  })
})

it.each([
  ['上级目录', `放到 ${F}/snow`, F],
  ['截断的名字', `放到 ${F}/snow`, `${F}/sn`],
  ['下级目录', `放到 ${F}/snow`, `${F}/snow/a`],
  ['路径中段', '放到 /data/电影/tmp/snow', '/tmp/snow'],
  ['在空格处截断的上级', '放到 /tmp/My Films/snow', '/tmp/My'],
  ['在空格处截断的末段', `放到 ${F}/Snow Line`, `${F}/Snow`],
  ['在空格处截断的中文名', `放到 ${F}/雪线 第一季`, `${F}/雪线`],
  ['引号中截断', `放到“${F}/Snow Line”`, `${F}/Snow`],
  ['引号中在标点处截断', `放到「${F}/雪线，第一季」`, `${F}/雪线`],
  ['英文引号中在撇号处截断', `放到 '${F}/Bob's Film'`, `${F}/Bob`],
  ['撇号后截断', `放到 ${F}/Dogs' Film`, `${F}/Dogs`],
  ['在书名号处截断', `放到 ${F}/《雪线》`, F],
  ['在末段引号处截断', `放到 ${F}/"雪线"`, F],
  ['在括号处截断', `放到 ${F}/雪线（第一季）`, `${F}/雪线`],
  ['括号没有写完', `放到 ${F}/（外置`, F],
  ['通配符的上级', `清理 ${F}/*`, F],
  ['回到上级的写法', `放到 ${F}/snow/..`, `${F}/snow`],
  ['网址路径', 'https://example.com/tmp/snow', '/tmp/snow'],
  ['网址中的中文路径', 'https://example.com/电影/tmp/snow', '/tmp/snow'],
  ['文件网址', 'file:///tmp/snow', '/tmp/snow'],
  ['没有协议的网址', 'example.com/tmp/snow', '/tmp/snow'],
  ['远程主机路径', 'me@host:/tmp/snow', '/tmp/snow'],
  ['文字中的斜杠', '日/夜各一场', '/夜'],
  ['斜杠命令', '/help', '/help'],
  ['没有提过', '开始吧', F],
])('拒绝用户没有写出的路径：%s', (_name, said, directory) => {
  expect(writtenDirectory([said], directory, posix)).toEqual({ rejected: 'unwritten' })
})

it.each(['https://example.com', '日/夜', '/', '放到 / 里', '/tmp/..'])('根目录一律拒绝：%s', said => {
  for (const root of ['/', '//', '/.', '/tmp/..']) expect(writtenDirectory([said], root, posix)).toEqual({ rejected: 'root' })
})

it('相对路径请用户补全', () => {
  for (const directory of ['films', './films', '~', '', 'C:\\films']) {
    expect(writtenDirectory([`放到 ${directory}`], directory, posix)).toEqual({ rejected: 'relative' })
  }
})

it('Windows 盘符、网络共享和两种分隔符按同样规则核对', () => {
  const check = (said: string, directory: string) => writtenDirectory([said], directory, win32)
  const snow = { path: 'D:\\My Films\\snow' }
  expect(check('放到 D:\\My Films\\snow，开始', 'D:\\My Films\\snow')).toEqual(snow)
  expect(check('放到D:/My Films/snow。', 'D:\\My Films\\snow\\')).toEqual(snow)
  expect(check('放到 “D:\\My Films\\snow”', 'D:/My Films/snow')).toEqual(snow)
  expect(check('放到 \\\\nas\\film\\snow，开始', '\\\\nas\\film\\snow')).toEqual({ path: '\\\\nas\\film\\snow' })
  for (const part of ['D:\\My Films', 'D:\\My', 'D:\\My Films\\sn', '\\My Films\\snow']) {
    expect(check('放到 D:\\My Films\\snow', part)).toEqual({ rejected: 'unwritten' })
  }
  for (const root of ['D:\\', 'D:/', '\\', '\\\\nas\\film']) expect(check(`放到 ${root}`, root)).toEqual({ rejected: 'root' })
})
