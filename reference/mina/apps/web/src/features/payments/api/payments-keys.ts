export const paymentKeys = {
  methods: () => ['admin', 'payments', 'methods'] as const,
  payment: (paymentId: string) => ['admin', 'payments', 'payment', paymentId] as const,
}
