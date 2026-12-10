import type { Metadata } from "next";
import { Inter, Manrope, JetBrains_Mono, Montserrat } from "next/font/google";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AuthProvider } from "../context/AuthContext";
import { ToastProvider } from "../context/ToastContext";
import { ThemeProvider } from "../context/ThemeContext";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-manrope",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const montserrat = Montserrat({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-montserrat",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Quantum Guru AI — AI-Native Quantum Studio",
  description: "The AI-Native Development Environment for Quantum Computing",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: "#0B0F17",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning className={`dark ${inter.variable} ${manrope.variable} ${jetbrainsMono.variable} ${montserrat.variable}`}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=window.location.pathname||'';var t=p.indexOf('/admin')===0?localStorage.getItem('qg_theme_admin'):null;var m=(t==='light'||t==='dark')?t:'dark';var d=document.documentElement;d.setAttribute('data-theme',m);d.classList.toggle('dark',m==='dark');d.style.colorScheme=m;}catch(e){}})();`,
          }}
        />
      </head>
      <body suppressHydrationWarning className="font-sans antialiased select-none">
        <AuthProvider>
          <ThemeProvider>
            <ToastProvider>
              {children}
            </ToastProvider>
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
