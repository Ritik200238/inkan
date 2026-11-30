import { redirect } from 'next/navigation';

// Kept so older links keep working.
export default function Page({ params }: { params: { locale: string; id: string } }) {
  redirect(`/${params.locale}/invoices/${params.id}`);
}
