import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth, signUpAllowed } from '@/lib/auth'
import { AuthForm } from '@/components/auth-form'

export default async function SignUpPage() {
  // Cadastro fechado: manda para o login (ver ALLOW_SIGNUP em lib/auth.ts)
  if (!signUpAllowed) redirect('/sign-in')
  const session = await auth.api.getSession({ headers: await headers() })
  if (session?.user) redirect('/')
  return <AuthForm mode="sign-up" allowSignUp />
}
