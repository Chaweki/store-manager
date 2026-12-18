// The `users` row as the Manager's services receive it, with no Payload import.
//
// Field for field the `User` interface that Payload 3.90.2 generated (removed with Payload), which was
// also Payload's `TypedUser`. The shape is unchanged, so every caller and test keeps its objects; the authenticated
// owner of a request is `OwnerUser` (native-auth.ts), this shape plus the session it authenticated. Types only.

export interface User {
  id: number
  role: 'owner'
  active: boolean
  updatedAt: string
  createdAt: string
  email: string
  resetPasswordToken?: string | null
  resetPasswordExpiration?: string | null
  salt?: string | null
  hash?: string | null
  resetPasswordRequestedAt?: string | null
  loginAttempts?: number | null
  lockUntil?: string | null
  sessions?: { id: string; createdAt?: string | null; expiresAt: string }[] | null
  password?: string | null
  collection: 'users'
}
