import { Injectable, signal, computed } from '@angular/core';

export interface Project {
  slug: string;
  title: string;
  category: string;
  description: string;
  imageUrl: string;
  technologies: string[];
  pdfUrl?: string;
  pdfLabel?: string;
}

@Injectable({
  providedIn: 'root'
})
export class ProjectService {
  // Signal containing our real projects data
  private projectsList = signal<Project[]>([
    {
      slug: 'askalaps-iot',
      title: 'Askalaps: Zeiterfassung und Projektsteuerung als Enterprise SaaS',
      category: 'IoT & Web-Applikation',
      description: 'Zeiterfassung, Projektsteuerung und Abrechnung in einer Plattform: Zeiten werden direkt im Arbeitsfluss erfasst, im Web, in der App oder über IoT-Schnittstellen, und fließen in Echtzeit in Budget, Planung und Rechnung.',
      imageUrl: 'Askalaps/teaser.webp',
      technologies: ['Angular 21', 'Quarkus (Java)', 'WebSockets', 'Docker','LoRaWAN', 'ESP32 (C++)', 'MQTT / ALBP']
    },
    {
      slug: 'askaclima',
      title: 'AskaClima: Smarte Heizungs- und Raumklima-Steuerung',
      category: 'IoT & Mobile App',
      description: 'Eigenes Smart-Home-System für eine Altbauwohnung mit Holzofen: ESP32-Sensoren in jedem Raum, Heizung nach Wochenplan mit PV-Überschuss, Warnungen per selbst gehostetem Push und eine Flutter-App für Android und Web.',
      imageUrl: 'askaclima/teaser.webp',
      technologies: ['Flutter', 'Node.js / TypeScript', 'ESP32 / PlatformIO', 'MQTT', 'InfluxDB', 'Docker', 'ntfy']
    },
    {
      slug: 'catcrime',
      title: 'Catcrime: Ein Jump-and-Run mit unendlich vielen Welten',
      category: 'Game Development',
      description: 'Pixel-Plattformer mit seed-basierter Levelgenerierung (Raumraster, Wave Function Collapse und A*-Lösbarkeitsprüfung), mehreren Stockwerken, Fallen und Gegnern sowie Echtzeit-Multiplayer über einen eigenen WebSocket-Server. Direkt auf dieser Website spielbar.',
      imageUrl: 'catcrime/level-wiese.webp',
      technologies: ['TypeScript', 'Canvas 2D', 'Angular 21', 'Node.js / WebSockets', 'Docker', 'GitHub Actions', 'Vitest']
    },
    {
      slug: 'homelab-netzwerk',
      title: 'Homelab: Meine eigene kleine Infrastruktur',
      category: 'Networking & Self-Hosting',
      description: 'OPNsense-Firewall mit getrennten Netzen für Office und Wohnung, Proxmox-Virtualisierung, Zugriff nur per VPN, eigenes GitLab mit CI/CD und selbst gehostete Dienste. Hier betreibe ich meine Projekte und teste neue Ansätze, bevor sie zu Kunden gehen.',
      imageUrl: 'homelab/netzwerk.svg',
      technologies: ['OPNsense', 'Proxmox VE', 'LXC', 'WireGuard', 'nginx', 'GitLab CI/CD', 'Docker Compose', 'LoRaWAN']
    },
    {
      slug: 'diplomarbeit-lademanager',
      title: 'Smart EV-Charging System: IoT & Energy Management',
      category: 'Forschung & Entwicklung',
      description: 'Verfassung und Ausarbeitung der wissenschaftlichen Diplomarbeit im Rahmen der Reife- und Diplomprüfung an der HTL Leonding. Konzeptioniert für den Projektpartner Flexsolution GMBH zur effizienten Erfassung, Verarbeitung und langfristigen Speicherung von Maschinen- und Sensordaten in einer PostgreSQL-Datenbank.',
      imageUrl: 'diplomarbeit/teaser.webp',
      technologies: ['Java', 'Modbus RTU/TCP', 'Raspberry Pi 4', 'Beckhoff', 'Jlibmodbus', 'PostgreSQL'],
      pdfUrl: 'diplomarbeit/diplomarbeit.pdf',
      pdfLabel: 'Diplomarbeit'
    },
    {
      slug: 'harfenbau-reschenhofer',
      title: 'Harfenbau Reschenhofer: Moderne Web-Architektur für traditionelles Handwerk',
      category: 'Webauftritt & Design',
      description: 'Entwicklung einer stilvollen, modernen Website für die Meisterwerkstatt von Franz Reschenhofer zur Präsentation von edlen Konzertharfen (wie Harfe Tribella und Harfe Linde) sowie die Bewerbung und Anmeldung zu Seminaren, Harfen-Workshops und Gesangskursen.',
      imageUrl: 'Harfenbau/teaser.webp',
      technologies: ['Angular 21', 'Bootstrap', 'Screendesign', 'SEO-Optimierung'],
      pdfUrl: 'Projektberichte/Harfenbau Projektbericht.pdf',
      pdfLabel: 'Projektbericht'
    },
    {
      slug: 'makani-bowls',
      title: 'Makani Bowls \'n Rolls: Omnichannel Menü- & Layout-Design',
      category: 'Editorial Design / Print Production / Digital Signage',
      description: 'Gestaltung und Umsetzung des Omnichannel Menü- & Layout-Designs für Makani Bowls \'n Rolls. Ganzheitliches visuelles Konzept für gedruckte Tischkarten bis hin zu digitalen Menü-Screens (Digital Signage) über der Kasse zur optimalen Informationsarchitektur.',
      imageUrl: 'Makani/teaser.webp',
      technologies: ['Figma', 'Affinity Publisher', 'Affinity Designer', 'BA-Connect'],
      pdfUrl: 'Projektberichte/Makani Projektbericht.pdf',
      pdfLabel: 'Projektbericht'
    }
  ]);

  // Read-only public signal
  projects = this.projectsList.asReadonly();

  // Returns a computed signal querying a project by its slug
  getProjectBySlug(slug: string) {
    return computed(() => this.projectsList().find(p => p.slug === slug));
  }
}
