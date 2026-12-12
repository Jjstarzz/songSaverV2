import { LiveSetClient } from './LiveSetClient'

interface Props { params: { id: string } }

export default function LiveSetPage({ params }: Props) {
  return <LiveSetClient id={params.id} />
}
