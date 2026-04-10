const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
} = require("discord.js");
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  getVoiceConnection,
  StreamType,
} = require("@discordjs/voice");
const ytdl = require("@distube/ytdl-core");
const YouTube = require("youtube-sr").default;
const fs = require("fs");
const path = require("path");

// Carregar token do .env
const envPath = path.join(__dirname, ".env");
const envContent = fs.readFileSync(envPath, "utf-8");
const TOKEN = envContent.match(/DISCORD_TOKEN=(.+)/)?.[1]?.trim();

if (!TOKEN || TOKEN === "seu_token_aqui") {
  console.error("❌ Configure o DISCORD_TOKEN no arquivo .env");
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

// Fila de músicas por servidor
const queues = new Map();

function getQueue(guildId) {
  if (!queues.has(guildId)) {
    queues.set(guildId, {
      songs: [],
      player: null,
      connection: null,
      playing: false,
    });
  }
  return queues.get(guildId);
}

// Registrar slash commands
const commands = [
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Toca um vídeo do YouTube no canal de voz")
    .addStringOption((opt) =>
      opt
        .setName("url")
        .setDescription("URL ou termo de busca do YouTube")
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Pula a música atual"),
  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Para a música e limpa a fila"),
  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Mostra a fila de músicas"),
  new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pausa a música atual"),
  new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Retoma a música pausada"),
].map((cmd) => cmd.toJSON());

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);
  try {
    console.log("🔄 Registrando slash commands...");
    await rest.put(Routes.applicationCommands(client.user.id), {
      body: commands,
    });
    console.log("✅ Slash commands registrados!");
  } catch (err) {
    console.error("Erro ao registrar commands:", err);
  }
}

async function playSong(guildId, interaction) {
  const queue = getQueue(guildId);

  if (queue.songs.length === 0) {
    queue.playing = false;
    if (queue.connection) {
      queue.connection.destroy();
      queue.connection = null;
    }
    queues.delete(guildId);
    return;
  }

  const song = queue.songs[0];
  queue.playing = true;

  try {
    const stream = ytdl(song.url, {
      filter: "audioonly",
      quality: "highestaudio",
      highWaterMark: 1 << 25,
    });
    const resource = createAudioResource(stream, {
      inputType: StreamType.Arbitrary,
    });

    queue.player.play(resource);
    queue.connection.subscribe(queue.player);
  } catch (err) {
    console.error("Erro ao tocar:", err);
    queue.songs.shift();
    await playSong(guildId, interaction);
  }
}

client.once("clientReady", async () => {
  console.log(`🤖 Bot online como ${client.user.tag}`);
  await registerCommands();
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const { commandName, guildId } = interaction;

  // --- PLAY ---
  if (commandName === "play") {
    const voiceChannel = interaction.member?.voice?.channel;
    if (!voiceChannel) {
      return interaction.reply({
        content: "❌ Você precisa estar em um canal de voz!",
        ephemeral: true,
      });
    }

    await interaction.deferReply();

    const input = interaction.options.getString("url");
    let songInfo;

    try {
      // Verificar se é URL ou termo de busca
      if (ytdl.validateURL(input)) {
        const info = await ytdl.getBasicInfo(input);
        songInfo = {
          title: info.videoDetails.title,
          url: info.videoDetails.video_url,
        };
      } else {
        const results = await YouTube.search(input, { limit: 1, type: "video" });
        if (results.length === 0) {
          return interaction.editReply("❌ Nenhum resultado encontrado.");
        }
        songInfo = { title: results[0].title, url: results[0].url };
      }
    } catch (err) {
      console.error("Erro na busca:", err);
      return interaction.editReply("❌ Erro ao buscar o vídeo.");
    }

    const queue = getQueue(guildId);
    queue.songs.push(songInfo);

    // Se não tem conexão, criar uma
    if (!queue.connection) {
      queue.connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: guildId,
        adapterCreator: interaction.guild.voiceAdapterCreator,
      });

      queue.player = createAudioPlayer();

      queue.player.on(AudioPlayerStatus.Idle, () => {
        queue.songs.shift();
        playSong(guildId, interaction);
      });

      queue.player.on("error", (err) => {
        console.error("Erro no player:", err);
        queue.songs.shift();
        playSong(guildId, interaction);
      });
    }

    if (!queue.playing) {
      await playSong(guildId, interaction);
      await interaction.editReply(`🎵 Tocando: **${songInfo.title}**`);
    } else {
      await interaction.editReply(
        `➕ Adicionado à fila: **${songInfo.title}** (posição ${queue.songs.length})`,
      );
    }
  }

  // --- SKIP ---
  if (commandName === "skip") {
    const queue = getQueue(guildId);
    if (!queue.playing) {
      return interaction.reply({
        content: "❌ Não tem nada tocando.",
        ephemeral: true,
      });
    }
    queue.player.stop();
    await interaction.reply("⏭️ Música pulada!");
  }

  // --- STOP ---
  if (commandName === "stop") {
    const queue = getQueue(guildId);
    if (!queue.connection) {
      return interaction.reply({
        content: "❌ O bot não está conectado.",
        ephemeral: true,
      });
    }
    queue.songs = [];
    queue.player?.stop();
    queue.connection?.destroy();
    queues.delete(guildId);
    await interaction.reply("⏹️ Música parada e fila limpa!");
  }

  // --- QUEUE ---
  if (commandName === "queue") {
    const queue = getQueue(guildId);
    if (queue.songs.length === 0) {
      return interaction.reply({
        content: "📭 A fila está vazia.",
        ephemeral: true,
      });
    }
    const list = queue.songs
      .map((s, i) => `${i === 0 ? "▶️" : `${i}.`} ${s.title}`)
      .slice(0, 10)
      .join("\n");
    await interaction.reply(`🎶 **Fila de músicas:**\n${list}`);
  }

  // --- PAUSE ---
  if (commandName === "pause") {
    const queue = getQueue(guildId);
    if (!queue.playing) {
      return interaction.reply({
        content: "❌ Não tem nada tocando.",
        ephemeral: true,
      });
    }
    queue.player.pause();
    await interaction.reply("⏸️ Música pausada!");
  }

  // --- RESUME ---
  if (commandName === "resume") {
    const queue = getQueue(guildId);
    if (!queue.player) {
      return interaction.reply({
        content: "❌ Não tem nada para retomar.",
        ephemeral: true,
      });
    }
    queue.player.unpause();
    await interaction.reply("▶️ Música retomada!");
  }
});

client.login(TOKEN);
