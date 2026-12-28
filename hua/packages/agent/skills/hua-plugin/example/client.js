window.__ModuleLoader__.load({
  id: '@local/hua-quick-shot',
  factory(require) {
    const { createElement } = require('react')
    const Hint = () => createElement('span', {
      'data-hua-quick-shot': '',
      style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
    }, '快速出图已就绪')
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'hua-quick-shot', order: 5,
        }, Hint))
      },
    }
  },
})
