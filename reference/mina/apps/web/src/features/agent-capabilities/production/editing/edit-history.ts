import { mergeEdit, type Edit } from '@mina/contracts/modules/production/edit-protocol'
import { resolveField } from './timeline'

export const sameEdit = (a: Edit | null, b: Edit | null) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Local undo is independent of server revisions. A gesture contributes one entry. */
export class EditHistory {
  entries: Edit[]
  index = 0
  present: Edit
  private beforeGesture: Edit | null = null
  constructor(edit: Edit) { this.entries = [edit]; this.present = edit }
  get active() { return this.beforeGesture !== null }
  get canUndo() { return this.index > 0 }
  get canRedo() { return this.index < this.entries.length - 1 }
  begin() { this.beforeGesture ??= this.present }
  change(edit: Edit, record = true) {
    if (sameEdit(edit, this.present)) return false
    this.present = edit
    if (record && !this.active) this.commit()
    return true
  }
  commit() {
    this.beforeGesture = null
    if (sameEdit(this.entries[this.index] ?? null, this.present)) return
    this.entries = [...this.entries.slice(0, this.index + 1), this.present].slice(-80)
    this.index = this.entries.length - 1
  }
  cancel() {
    if (this.beforeGesture) this.present = this.beforeGesture
    this.beforeGesture = null
  }
  travel(delta: number) {
    this.commit()
    const next = this.entries[this.index + delta]
    if (!next) return false
    this.index += delta; this.present = next
    return true
  }
  /** Bring independent server changes into every local snapshot, preserving undo after save. */
  rebase(submitted: Edit, remote: Edit) {
    if (sameEdit(submitted, remote)) return
    const apply = (edit: Edit) => {
      const merged = mergeEdit(submitted, remote, edit, 'person')
      return merged.conflicts.reduce((next, conflict) => resolveField(next, conflict, true), merged.edit)
    }
    this.entries = this.entries.map(apply)
    this.present = apply(this.present)
    if (this.beforeGesture) this.beforeGesture = apply(this.beforeGesture)
  }
}
