import { Geist } from "next/font/google";
import SmoothScroll from "./components/SmoothScroll";
import Navbar from "./components/Navbar";
import "./globals.css";

const geist = Geist({ subsets: ["latin"] });

export const metadata = { title: "Juan Alvarez Portfolio" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={geist.className}>
      <body className="antialiased">
        <SmoothScroll>
          <div className="flex min-h-dvh flex-col">
            <header className="mx-auto w-full max-w-[928px] py-13">
              <Navbar />
            </header>
            {children}
          </div>
        </SmoothScroll>
      </body>
    </html>
  );
}