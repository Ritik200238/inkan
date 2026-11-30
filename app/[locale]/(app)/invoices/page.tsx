import { redirect } from 'next/navigation';

// The invoice list is part of the account page.
export default function Page({ params }: { params: { locale: string } }) {
  redirect(`/${params.locale}/dashboard`);
}
