import { Body, Controller, HttpCode, HttpStatus, Injectable, Module, Post } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { BillingType, ConsultationStatus, PaymentStatus, Prisma, Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { IsIn, IsOptional } from 'class-validator';
import { Public } from '../common/auth';
import { DEMO_EMAIL_DOMAIN, DEMO_EMAILS } from '../common/demo';
import { EncryptionModule, EncryptionService } from '../common/encryption.service';
import { PrismaModule, PrismaService } from '../common/prisma.service';
import { dayRangeInAppTimezone } from '../common/time';
import { CURRENT_PRIVACY_POLICY_VERSION } from '../auth/auth.module';

/**
 * One-click demo for visitors (recruiters, the portfolio).
 *
 * `POST /auth/demo` signs the visitor into a fixed demo psychologist or demo patient
 * whose data looks lived-in: a month of self-assessments, paid and pending sessions,
 * guidelines and a chat. The data is rebuilt once a day, relative to "today", so the
 * charts never go stale and whatever visitors change is undone by the next day.
 *
 * Safety: the accounts sit on a reserved e-mail domain (`common/demo.ts`), have random
 * passwords nobody knows, are flagged isTestUser, and the destructive routes (delete
 * account, change profile/credentials, switch professional) refuse demo sessions.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 30;
const SESSION_PRICE = 180;
const RESET_ACTION = 'DEMO_RESET';
/** Arbitrary constant for pg_advisory_xact_lock: two first visits of the day must not both rebuild. */
const RESET_LOCK_KEY = 74_210_301;

type Trend = (t: number) => number;

interface DemoPatient {
  key: string;
  fullName: string;
  email: string;
  cpf: string;
  /** Wellbeing baseline on the 1–5 scale, t = 0 (a month ago) … 1 (today). */
  trend: Trend;
  /** Weekday slot: days after the reference week start, and hour of the session. */
  slot: { day: number; hour: number };
  answersToday: boolean;
}

const PATIENTS: DemoPatient[] = [
  {
    key: 'marina',
    fullName: 'Marina Alves',
    email: DEMO_EMAILS.patient,
    cpf: '123.456.789-09',
    trend: (t) => 2.3 + 1.6 * t,
    slot: { day: 1, hour: 9 },
    // Left unanswered so a visitor signed in as the patient can fill today's form.
    answersToday: false,
  },
  {
    key: 'rafael',
    fullName: 'Rafael Souza',
    email: `rafael@${DEMO_EMAIL_DOMAIN}`,
    cpf: '987.654.321-00',
    trend: () => 3.3,
    slot: { day: 2, hour: 14 },
    answersToday: true,
  },
  {
    key: 'juliana',
    fullName: 'Juliana Costa',
    email: `juliana@${DEMO_EMAIL_DOMAIN}`,
    cpf: '111.444.777-35',
    trend: (t) => 2.8 + 0.9 * t,
    slot: { day: 3, hour: 10 },
    answersToday: true,
  },
  {
    key: 'carlos',
    fullName: 'Carlos Mendes',
    email: `carlos@${DEMO_EMAIL_DOMAIN}`,
    cpf: '222.333.444-05',
    // Fine for three weeks, then sliding: this is the patient that raises the clinical alert.
    trend: (t) => (t < 0.7 ? 3.6 : 3.6 - (t - 0.7) * 6),
    slot: { day: 4, hour: 16 },
    answersToday: true,
  },
];

const PROFESSIONAL = {
  fullName: 'Dra. Helena Duarte',
  email: DEMO_EMAILS.professional,
  crp: '06/00000 (demo)',
  pixKey: `pix@${DEMO_EMAIL_DOMAIN}`,
};

const NOTES: Record<string, Record<number, string>> = {
  marina: {
    1: 'Dormi melhor seguindo a rotina combinada.',
    4: 'Consegui fazer a respiração antes da reunião.',
    18: 'Semana pesada no trabalho, pouca energia.',
    26: 'Acordei várias vezes durante a noite.',
  },
  carlos: {
    0: 'Ansiedade alta de novo, difícil desligar à noite.',
    3: 'Discussão em casa, fiquei mal o resto do dia.',
  },
  juliana: { 2: 'Saí com amigas pela primeira vez em semanas.' },
};

const GUIDELINES = [
  {
    patient: 'marina',
    daysAgo: 2,
    title: 'Rotina de sono',
    text: 'Tente manter o mesmo horário para dormir e acordar, inclusive no fim de semana. Evite telas nos 30 minutos antes de deitar.',
  },
  {
    patient: 'marina',
    daysAgo: 9,
    title: 'Respiração 4-7-8',
    text: 'Quando a ansiedade subir, inspire por 4 segundos, segure por 7 e solte em 8. Repita quatro vezes.',
  },
  {
    patient: 'marina',
    daysAgo: 20,
    title: 'Diário de gatilhos',
    text: 'Anote no fim do dia uma situação que te deixou tensa e o que você sentiu no corpo. Vamos olhar juntas na próxima sessão.',
  },
  {
    patient: 'carlos',
    daysAgo: 5,
    title: 'Pausas ao longo do dia',
    text: 'Programe três pausas de cinco minutos: levante, beba água e respire devagar antes de voltar à tarefa.',
  },
];

/** [sender, daysAgo, hour, minute, text]; 'pro' or 'patient'. */
const CHAT: Array<['pro' | 'patient', number, number, number, string]> = [
  ['pro', 3, 18, 5, 'Oi, Marina! Como foi a semana com a rotina de sono?'],
  ['patient', 3, 20, 40, 'Oi, Dra. Helena! Melhorou bastante, só tive uma noite ruim.'],
  ['pro', 2, 9, 15, 'Que bom! Deixei uma orientação nova no seu mural sobre isso.'],
  ['patient', 1, 21, 2, 'Vi sim, obrigada. Vou tentar seguir à risca esta semana.'],
  ['pro', 0, 8, 30, 'Combinado. Lembra de preencher a autoavaliação de hoje 🙂'],
];

/** Deterministic PRNG so the demo looks the same from one reset to the next. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clampScore = (value: number) => Math.min(5, Math.max(1, Math.round(value)));

class DemoLoginDto {
  @IsOptional() @IsIn(['PROFESSIONAL', 'PATIENT']) role?: 'PROFESSIONAL' | 'PATIENT';
}

@Injectable()
class DemoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: EncryptionService,
  ) {}

  async login(role: 'PROFESSIONAL' | 'PATIENT' = 'PROFESSIONAL') {
    await this.ensureFresh();

    const email = role === 'PATIENT' ? DEMO_EMAILS.patient : DEMO_EMAILS.professional;
    const user = await this.prisma.user.findUniqueOrThrow({ where: { email }, include: { settings: true } });
    const accessToken = this.jwt.sign({ sub: user.id, role: user.role, email: user.email, ver: user.tokenVersion });

    // Same shape as POST /auth/login, so the web app treats it as a normal session.
    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        name: user.fullName,
        email: user.email,
        role: user.role,
        cpf: user.cpf,
        pixKey: user.settings?.pixKey || '',
        sessionPrice: user.settings ? Number(user.settings.sessionDefaultPrice) : undefined,
        cancelLimitHours: user.settings?.cancellationLimitHours,
        consentedAt: user.consentedAt,
        isDemo: true,
      },
      accessToken,
      token: accessToken,
    };
  }

  /** Rebuilds the demo data unless it was already rebuilt today (product timezone). */
  private async ensureFresh() {
    const { start: todayStart } = dayRangeInAppTimezone();
    const isFresh = async (tx: Prisma.TransactionClient) => {
      const pro = await tx.user.findUnique({ where: { email: PROFESSIONAL.email }, select: { id: true, isDeleted: true } });
      if (!pro || pro.isDeleted) return false;
      const lastReset = await tx.auditLog.findFirst({
        where: { actorId: pro.id, action: RESET_ACTION, createdAt: { gte: todayStart } },
        select: { id: true },
      });
      return !!lastReset;
    };

    // Cheap path for every visit after the first one of the day.
    if (await isFresh(this.prisma)) return;

    await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(${RESET_LOCK_KEY})::text AS locked`;
        if (await isFresh(tx)) return; // another request rebuilt it while we waited
        await this.rebuild(tx);
      },
      { maxWait: 15_000, timeout: 60_000 },
    );
  }

  private async rebuild(tx: Prisma.TransactionClient) {
    const now = Date.now();
    const consent = { consentedAt: new Date(now), consentVersion: CURRENT_PRIVACY_POLICY_VERSION };
    // Nobody ever types these passwords: the demo route is the only way in.
    const unusablePassword = await bcrypt.hash(randomBytes(32).toString('hex'), 10);

    const upsertUser = (data: { email: string; fullName: string; role: Role; cpf?: string; crp?: string }) =>
      tx.user.upsert({
        where: { email: data.email },
        create: { ...data, password: unusablePassword, isTestUser: true, ...consent },
        update: { fullName: data.fullName, cpf: data.cpf ?? null, crp: data.crp ?? null, isDeleted: false, isTestUser: true, ...consent },
      });

    const pro = await upsertUser({ email: PROFESSIONAL.email, fullName: PROFESSIONAL.fullName, role: Role.PROFESSIONAL, crp: PROFESSIONAL.crp });
    const patients = new Map<string, { id: string; def: DemoPatient }>();
    for (const def of PATIENTS) {
      const user = await upsertUser({ email: def.email, fullName: def.fullName, role: Role.PATIENT, cpf: def.cpf });
      patients.set(def.key, { id: user.id, def });
    }
    const patientIds = [...patients.values()].map((p) => p.id);
    const everyone = [pro.id, ...patientIds];

    // Wipe whatever visitors (or the previous day) left behind. Consultations first:
    // their patient foreign key is RESTRICT.
    await tx.consultation.deleteMany({ where: { OR: [{ professionalId: pro.id }, { patientId: { in: patientIds } }] } });
    await tx.chatMessage.deleteMany({ where: { OR: [{ senderId: { in: everyone } }, { receiverId: { in: everyone } }] } });
    await tx.selfAssessment.deleteMany({ where: { patientId: { in: patientIds } } });
    await tx.guideline.deleteMany({ where: { OR: [{ professionalId: pro.id }, { patientId: { in: patientIds } }] } });
    await tx.professionalPatient.deleteMany({ where: { OR: [{ professionalId: pro.id }, { patientId: { in: patientIds } }] } });
    await tx.patientInvitation.deleteMany({ where: { professionalId: pro.id } });

    await tx.professionalSettings.upsert({
      where: { professionalId: pro.id },
      create: { professionalId: pro.id, pixKey: PROFESSIONAL.pixKey, sessionDefaultPrice: SESSION_PRICE, cancellationLimitHours: 24 },
      update: { pixKey: PROFESSIONAL.pixKey, sessionDefaultPrice: SESSION_PRICE, cancellationLimitHours: 24 },
    });
    await tx.professionalPatient.createMany({ data: patientIds.map((patientId) => ({ professionalId: pro.id, patientId })) });

    /** An instant on a calendar day relative to today, in the product's timezone. */
    const at = (dayOffset: number, hour: number, minute = 0) =>
      new Date(dayRangeInAppTimezone(new Date(now + dayOffset * DAY_MS)).start.getTime() + (hour * 60 + minute) * 60_000);

    const encrypted = (text: string) => ({ value: this.crypto.encrypt(text), version: this.crypto.activeVersion });

    // A month of self-assessments per patient.
    const assessments: Prisma.SelfAssessmentCreateManyInput[] = [];
    PATIENTS.forEach((def, index) => {
      const random = mulberry32(1000 + index);
      const patientId = patients.get(def.key)!.id;
      for (let daysAgo = HISTORY_DAYS; daysAgo >= 0; daysAgo--) {
        const noise = () => (random() - 0.5) * 1.4;
        const base = def.trend((HISTORY_DAYS - daysAgo) / HISTORY_DAYS);
        if (daysAgo === 0 && !def.answersToday) continue;
        if (daysAgo > 0 && random() < 0.1) continue; // real people skip a day now and then
        const note = NOTES[def.key]?.[daysAgo];
        const enc = note ? encrypted(note) : null;
        assessments.push({
          patientId,
          moodScore: clampScore(base + noise()),
          sleepScore: clampScore(base + noise()),
          energyScore: clampScore(base + noise()),
          anxietyScore: clampScore(6 - base + noise()),
          socialInteraction: random() < 0.35 + base / 8,
          quickNote: note ?? null,
          encryptedNote: enc?.value ?? null,
          noteKeyVersion: enc?.version ?? null,
          createdAt: at(-daysAgo, 20, Math.floor(random() * 50)),
        });
      }
    });
    await tx.selfAssessment.createMany({ data: assessments });

    // Weekly sessions: four weeks back, two weeks ahead.
    const consultations: Prisma.ConsultationCreateManyInput[] = [];
    const weekStart = -28 - new Date(now).getUTCDay(); // a Sunday four weeks ago
    for (const { id: patientId, def } of patients.values()) {
      const pastSessions: number[] = [];
      for (let week = 0; week < 6; week++) {
        const when = at(weekStart + week * 7 + def.slot.day, def.slot.hour);
        const isPast = when.getTime() < now;
        if (isPast) pastSessions.push(consultations.length);
        consultations.push({
          professionalId: pro.id,
          patientId,
          patientNameForTax: def.fullName,
          patientCpfForTax: def.cpf,
          dateTime: when,
          sessionPrice: SESSION_PRICE,
          billingType: BillingType.PER_SESSION,
          status: isPast ? ConsultationStatus.COMPLETED : ConsultationStatus.SCHEDULED,
          paymentStatus: isPast ? PaymentStatus.PAID : PaymentStatus.PENDING,
          paymentConfirmedAt: isPast ? new Date(when.getTime() + 2 * 60 * 60_000) : null,
        });
      }
      // A few loose ends so the finance screen has something to chase.
      const unpaid = (position: number) => {
        const row = consultations[pastSessions[pastSessions.length - position]];
        if (row) Object.assign(row, { paymentStatus: PaymentStatus.PENDING, paymentConfirmedAt: null });
      };
      if (def.key === 'rafael') unpaid(1);
      if (def.key === 'carlos') { unpaid(1); unpaid(2); }
      if (def.key === 'juliana') {
        const row = consultations[pastSessions[pastSessions.length - 2]];
        if (row) Object.assign(row, { status: ConsultationStatus.PATIENT_NO_SHOW, paymentStatus: PaymentStatus.PENDING, paymentConfirmedAt: null });
      }
    }
    await tx.consultation.createMany({ data: consultations });

    for (const guideline of GUIDELINES) {
      const text = encrypted(guideline.text);
      const title = encrypted(guideline.title);
      await tx.guideline.create({
        data: {
          professionalId: pro.id,
          patientId: patients.get(guideline.patient)!.id,
          text: guideline.text,
          encryptedText: text.value,
          textKeyVersion: text.version,
          encryptedTitle: title.value,
          titleKeyVersion: title.version,
          createdAt: at(-guideline.daysAgo, 13, 10),
        },
      });
    }

    const marinaId = patients.get('marina')!.id;
    const chat: Prisma.ChatMessageCreateManyInput[] = CHAT.map(([from, daysAgo, hour, minute, text], index) => {
      const enc = encrypted(text);
      const isLast = index === CHAT.length - 1;
      const createdAt = at(-daysAgo, hour, minute);
      return {
        senderId: from === 'pro' ? pro.id : marinaId,
        receiverId: from === 'pro' ? marinaId : pro.id,
        messageText: text,
        encryptedText: enc.value,
        textKeyVersion: enc.version,
        // The last message stays unread so the patient sees the chat badge.
        isRead: !isLast,
        createdAt: createdAt.getTime() > now ? new Date(now - 60_000) : createdAt,
      };
    });
    await tx.chatMessage.createMany({ data: chat });

    await tx.auditLog.create({
      data: { actorId: pro.id, action: RESET_ACTION, details: 'Dados da demonstração pública recriados.' },
    });
  }
}

@ApiTags('auth')
@Controller('auth')
class DemoController {
  constructor(private readonly demo: DemoService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('demo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Entrar na demonstração',
    description: 'Abre uma sessão na conta de demonstração (psicóloga ou paciente) com dados fictícios recriados diariamente.',
  })
  @ApiBody({ type: DemoLoginDto, required: false })
  @ApiResponse({ status: 200, description: 'Sessão de demonstração. Retorna user + accessToken, como o login.' })
  login(@Body() dto: DemoLoginDto) {
    return this.demo.login(dto?.role);
  }
}

@Module({ imports: [PrismaModule, EncryptionModule], controllers: [DemoController], providers: [DemoService] })
export class DemoModule {}
