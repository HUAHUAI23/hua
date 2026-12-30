/** 从当前输入框新建一本知识库并粘贴资料，返回资料编辑页。 */
import { expect, type Page } from 'playwright/test'

export async function addBook(page: Page, name: string, title: string, text: string) {
  const book = page.getByTestId('hua-knowledge')
  await page.getByTestId('knowledge-picker').click()
  const menu = page.getByRole('dialog', { name: /这个对话用哪些知识库|Libraries for this conversation/ })
  await menu.getByRole('button', { name: /新建知识库|New library/ }).click()
  const form = page.getByRole('dialog', { name: /^(新建知识库|New library)$/ })
  await form.getByLabel(/^(名称|Name)$/).fill(name)
  await form.getByRole('button', { name: /^(创建|Create)$/ }).click()
  await book.getByRole('button', { name: /^(添加资料|Add sources)$/ }).click()
  await page.getByRole('menuitem', { name: /^(粘贴文字|Paste text)$/ }).click()
  const paste = page.getByRole('dialog', { name: /^(粘贴文字|Paste text)$/ })
  await paste.getByLabel(/^(名称|Name)$/).fill(title)
  await paste.getByLabel(/^(正文|Text)$/).fill(text)
  await paste.getByRole('button', { name: /^(创建|Create)$/ }).click()
  await expect(book.getByRole('textbox', { name: /的正文$|^Content of/ })).toHaveValue(text)
  return book
}
