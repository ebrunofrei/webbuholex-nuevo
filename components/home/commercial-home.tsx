"use client";

import Image from "next/image";
import Link from "next/link";
import { publicServices } from "@/data/services";
import { buildWhatsAppUrl } from "@/lib/contact-links";
import styles from "./commercial-home.module.css";

const previewSlugs = [
  "asesoria-juridica",
  "buhodoc",
  "servicios-gubernamentales",
  "ingenieria-civil-saneamiento-inmobiliario",
] as const;

export function CommercialHome() {
  const curatedServices = previewSlugs
    .map((slug) => publicServices.find((service) => service.slug === slug))
    .filter((service): service is (typeof publicServices)[number] => Boolean(service));

  return (
    <div className={styles.home}>
      <header className={styles.brandHeader}>
        <h1 className={styles.heroTitle}>Bienvenido a tu plataforma jurídica interactiva</h1>
        <nav className={styles.directNav} aria-label="Accesos directos públicos">
          <Link href="/servicios" className={styles.directNavLink}>
            Servicios
          </Link>
          <span className={styles.directNavSeparator} aria-hidden="true">
            ·
          </span>
          <Link href="/jurisprudencia" className={styles.directNavLink}>
            Jurisprudencia
          </Link>
          <span className={styles.directNavSeparator} aria-hidden="true">
            ·
          </span>
          <Link href="/consulta-profesional" className={styles.directNavLink}>
            Consulta profesional
          </Link>
        </nav>
      </header>

      <div className={styles.heroDualContainer}>
        <Link className={`${styles.choice} ${styles.publicChoice}`} href="/explorar">
          <div className={styles.choiceContent}>
            <p>ÁREA PÚBLICA</p>
            <h2>Acceder a tu Información pública</h2>
            <span>Jurisprudencia, servicios profesionales, recursos jurídicos y canales de atención.</span>
            <strong className={styles.choiceAction}>EXPLORAR <i aria-hidden="true">→</i></strong>
          </div>
        </Link>

        <div className={styles.owlContainer} aria-hidden="true">
          <div className={styles.owl}>
            <div className={styles.owlHalo}>
              <Image className={styles.owlImage} src="/brand/buho-institucional.png" alt="" width={783} height={1057} priority sizes="(max-width: 1023px) 150px, (max-width: 1200px) 200px, 250px" />
            </div>
          </div>
          <p className={styles.owlSlogan}>Derecho, tecnología y criterio profesional en un solo espacio.</p>
        </div>

        <Link className={`${styles.choice} ${styles.intelligentChoice}`} href="/app">
          <div className={styles.choiceContent}>
            <p>INNOVACIÓN INTERNA</p>
            <h2>Espacio IA legal</h2>
            <span>Orientación jurídica y herramientas inteligentes para acompañar su experiencia en BúhoLex.</span>
            <small>En desarrollo</small>
            <strong className={styles.choiceAction}>INGRESAR <i aria-hidden="true">→</i></strong>
          </div>
        </Link>
      </div>

      <section className={styles.commercialSection} aria-labelledby="commercial-preview-title">
        <div className={styles.sectionContainer}>
          <div className={styles.sectionHeader}>
            <p className={styles.sectionEyebrow}>SERVICIOS PROFESIONALES</p>
            <h2 id="commercial-preview-title" className={styles.sectionTitle}>
              Criterio jurídico y técnico respaldado por EMCCON
            </h2>
            <p className={styles.sectionSubtitle}>
              Atención profesional individualizada para resolver contingencias, estructurar documentos y proteger decisiones estratégicas.
            </p>
          </div>

          <div className={styles.servicesGrid}>
            {curatedServices.map((service) => (
              <article key={service.id} className={styles.serviceCard}>
                <span className={styles.serviceCategoryBadge}>
                  {service.category.toUpperCase()}
                </span>
                <h3 className={styles.serviceCardTitle}>{service.title}</h3>
                <p className={styles.serviceCardSummary}>{service.summary}</p>
                <Link
                  href={`/servicios/${service.slug}`}
                  className={styles.serviceCardAction}
                >
                  <span>Conocer servicio</span>
                  <span aria-hidden="true">→</span>
                </Link>
              </article>
            ))}
          </div>

          <div className={styles.catalogLinkRow}>
            <Link href="/servicios" className={styles.allServicesLink}>
              VER TODOS LOS SERVICIOS
            </Link>
          </div>
        </div>
      </section>

      <section className={styles.jurisprudenceSection} aria-labelledby="jurisprudence-discovery-title">
        <div className={styles.sectionContainer}>
          <div className={styles.jurisprudenceCard}>
            <div className={styles.jurisprudenceContent}>
              <p className={styles.sectionEyebrow}>CATÁLOGO JURISPRUDENCIAL</p>
              <h2 id="jurisprudence-discovery-title" className={styles.jurisprudenceTitle}>
                Consulta y Criterios Jurisprudenciales
              </h2>
              <p className={styles.jurisprudenceText}>
                Consulte resoluciones estructuradas, criterios vinculantes y doctrina judicial incorporada al catálogo público de BúhoLex. La disponibilidad depende de registros previamente verificados y habilitados.
              </p>
            </div>
            <div className={styles.jurisprudenceActionWrap}>
              <Link href="/jurisprudencia" className={styles.jurisprudenceAction}>
                <span>EXPLORAR JURISPRUDENCIA</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className={styles.conversionSection} aria-labelledby="conversion-title">
        <div className={styles.sectionContainer}>
          <div className={styles.conversionBox}>
            <div className={styles.conversionContent}>
              <h2 id="conversion-title" className={styles.conversionTitle}>
                ¿Necesita evaluar una situación legal concreta?
              </h2>
              <p className={styles.conversionText}>
                Comuníquese directamente con nuestro equipo corporativo o complete una solicitud estructurada de atención.
              </p>
            </div>
            <div className={styles.conversionActions}>
              <a
                href={buildWhatsAppUrl()}
                className={styles.whatsappButton}
                target="_blank"
                rel="noopener noreferrer"
              >
                CONSULTAR POR WHATSAPP
              </a>
              <Link href="/consulta-profesional" className={styles.evaluationButton}>
                SOLICITAR EVALUACIÓN
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
