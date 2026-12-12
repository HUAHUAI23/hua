import { useAuth } from '../../auth/components/auth-provider'
import { adminAccessOf, type AdminAccess } from '../domain/admin-access'

export const useAdminAccess = (): AdminAccess => adminAccessOf(useAuth().user?.role)
