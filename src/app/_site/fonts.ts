import {
  Anybody, Bungee_Inline, Chango, Diplomata_SC, Familjen_Grotesk, Limelight, Racing_Sans_One, Rye, Sancreek, Ultra,
} from "next/font/google";

/** One flexible family does every headline: it stretches from narrow to wide, so each line can be set to full width like wood type. */
const display = Anybody({ subsets: ["latin"], axes: ["wdth"], variable: "--display" });
const body = Familjen_Grotesk({ subsets: ["latin"], variable: "--body" });
export const siteFonts = `${display.variable} ${body.variable}`;

/** Each trade on the street has its own sign writer. Loaded after the text, as they are decoration. */
const pets = Chango({ weight: "400", subsets: ["latin"], preload: false });
const salon = Limelight({ weight: "400", subsets: ["latin"], preload: false });
const garage = Racing_Sans_One({ weight: "400", subsets: ["latin"], preload: false });
const plumber = Bungee_Inline({ weight: "400", subsets: ["latin"], preload: false });
const florist = Sancreek({ weight: "400", subsets: ["latin"], preload: false });
const heating = Ultra({ weight: "400", subsets: ["latin"], preload: false });
const tutor = Rye({ weight: "400", subsets: ["latin"], preload: false });
const homes = Diplomata_SC({ weight: "400", subsets: ["latin"], preload: false });
export const signs = {
  pets: pets.className, salon: salon.className, garage: garage.className, plumber: plumber.className,
  florist: florist.className, heating: heating.className, tutor: tutor.className, homes: homes.className,
};
