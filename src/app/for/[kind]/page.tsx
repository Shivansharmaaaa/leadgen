import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { signs } from "@/app/_site/fonts";
import { Frame } from "@/app/_site/Frame";
import { callFor, findKind, KINDS } from "@/app/_site/kinds";
import { Lines } from "@/app/_site/Lines";
import { Order } from "@/app/_site/Order";
import { Phone } from "@/app/_site/Phone";
import f from "@/app/_site/front.module.css";
import k from "./kind.module.css";

type Props = { params: Promise<{ kind: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => KINDS.map((x) => ({ kind: x.slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const kind = findKind((await params).kind);
  return kind ? { title: `${kind.title} | Leadgen`, description: kind.description, alternates: { canonical: `/for/${kind.slug}` } } : {};
}

export default async function KindPage({ params }: Props) {
  const kind = findKind((await params).kind);
  if (!kind) notFound();
  return (
    <Frame wide ask="#demo">
      <div className={f.front}>
        <section className={k.hero}>
          <div className={k.say}>
            <h1>{kind.headline}</h1>
            <p>{kind.intro}</p>
            <a className={f.go} href="#demo">Request a demo</a>
          </div>
          <div className={`${k.shop} ${f.slab} ${f[kind.sign]}`} aria-hidden="true">
            <Phone ringing={false} />
            <p className={signs[kind.sign]} style={{ "--letters": kind.board.length } as React.CSSProperties}>{kind.board}</p>
          </div>
        </section>

        <section className={k.rings}>
          <h2>They ring to ask</h2>
          <ul>{kind.ask.map((q) => <li key={q}>{q}</li>)}</ul>
          <p>It answers from the services, prices and hours you give it. When the answer isn&rsquo;t there, it&rsquo;s told to say you&rsquo;ll confirm it.</p>
        </section>

        <section className={f.spread}>
          <div className={f.desk}>
            <h2>The call</h2>
            <p>We wrote this example. The business and the caller aren&rsquo;t real. Real calls vary, and there&rsquo;s a short pause before each reply.</p>
          </div>
          <Lines id={kind.sign} sign={kind.board} call={callFor(kind)} />
        </section>

        <section className={k.yours}>
          <h2>Still yours</h2>
          <ul>{kind.person.map((p) => <li key={p}>{p}</li>)}</ul>
          <p>
            These should reach a person. It takes their number and texts your team. It can&rsquo;t transfer a live call, and it looks for particular words,
            so it won&rsquo;t catch every one. Read the inbox, especially at the start.
          </p>
        </section>

        <section className={f.directory}>
          <h2>Fair questions</h2>
          <div className={k.answers}>
            {kind.questions.map((x) => <div key={x.q}><h3>{x.q}</h3><p>{x.a}</p></div>)}
          </div>
          <p className={k.others}>More on <Link href="/">how it works, your number and your calendar</Link>.</p>
        </section>

        <Order trade={kind.form} />
      </div>
    </Frame>
  );
}
