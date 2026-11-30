import { redirect } from 'next/navigation';

// Auditing happens on the verify page.
export default function Page({ params }: { params: { locale: string } }) {
  redirect(`/${params.locale}/verify`);
}
