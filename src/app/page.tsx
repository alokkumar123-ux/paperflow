import Link from "next/link";
import { ArrowDown, ArrowUpRight, Banknote, Printer, QrCode, Upload } from "lucide-react";
import PendulumHero from "@/components/PendulumHero";
import type { PendulumOptions } from "@/lib/pendulum/engine";
import "./landing.css";

const hero: PendulumOptions = {
  questions: [
    { text: "Long queues?", link: "#how-it-works" },
    { text: "Busy counter?", link: "#how-it-works" },
    { text: "Need a print?", link: "#how-it-works" },
    { text: "More copies?", link: "#how-it-works" },
  ],
  answer: "Print smarter.",
  answerLink: "/auth",
  colors: { bg: "#e75325", ink: "#191919", paper: "#fff4e5", tile: "#211c19", bg2: "#211c19" },
  wipe: false,
  uppercase: true,
  letters: "P",
  logo: "",
  speed: 0.85,
  tileScale: 1.12,
};

const steps = [
  { icon: QrCode, title: "Scan", description: "Scan the shop’s QR code from your phone." },
  { icon: Upload, title: "Upload", description: "Choose files, pages, copies and print layout." },
  { icon: Banknote, title: "Pay", description: "Pay online or at the counter, depending on the shop." },
  { icon: Printer, title: "Collect", description: "Track your ticket and collect your prints." },
];

export default function HomePage() {
  return (
    <div className="paperflow-landing">
      <div className="landing-hero-wrap">
        <header className="landing-nav">
          <Link href="/" className="landing-brand" aria-label="PaperFlow home">
            <span className="landing-mark">P</span>
            <span>PaperFlow</span>
          </Link>
          <nav aria-label="Main navigation">
            <a href="#how-it-works" className="landing-nav-link">How it works</a>
            <Link href="/auth" className="landing-nav-cta">Shop dashboard <ArrowUpRight size={16} /></Link>
          </nav>
        </header>
        <main>
          <PendulumHero options={hero}>
            <p className="landing-tagline">Scan. Upload. Pay. Collect.</p>
            <Link href="/auth" className="landing-primary">Open your shop <ArrowUpRight size={17} /></Link>
            <a href="#how-it-works" className="landing-scroll" aria-label="Explore how PaperFlow works"><ArrowDown size={17} /></a>
          </PendulumHero>
          <section className="landing-process" id="how-it-works" aria-labelledby="process-heading">
            <div className="landing-process-intro">
              <h2 id="process-heading">From phone<br />to printer.</h2>
              <p>PaperFlow helps print shops manage orders and payments in one place. Customers send their files and get a ticket. Owners manage the queue and print.</p>
            </div>
            <ol className="landing-steps">
              {steps.map(({ icon: Icon, title, description }) => (
                <li key={title}>
                  <Icon size={30} strokeWidth={1.6} aria-hidden="true" />
                  <h3>{title}</h3>
                  <p>{description}</p>
                </li>
              ))}
            </ol>
            <div className="landing-process-footer">
              <p>Ready to get your shop online?</p>
              <Link href="/auth" className="landing-dark-cta">Get started <ArrowUpRight size={18} /></Link>
            </div>
          </section>
        </main>
      </div>
      <footer className="landing-footer">
        <Link href="/" className="landing-brand"><span className="landing-mark">P</span>PaperFlow</Link>
        <Link href="/auth">Sign in <ArrowUpRight size={15} /></Link>
      </footer>
    </div>
  );
}
