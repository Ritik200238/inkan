import { redirect } from 'next/navigation';

// Kept so older links keep working.
export default function Page({ params }: { params: { locale: string } }) {
  redirect(`/${params.locale}/invoices/create`);
}
