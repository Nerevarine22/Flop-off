import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'FLOP Testnet Analytics', description: 'A clearer view of the FLOP testnet.' };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body>{children}</body></html> }
