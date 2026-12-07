import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import InputAdornment from '@mui/material/InputAdornment'
import OutlinedInput from '@mui/material/OutlinedInput'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowUp, Sparkles } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { askAboutPlan, createBriefing, getHealth, type AskTurn } from '@/api/client'

const SUGGESTIONS = ['Why not the fastest route?', "What's the riskiest stretch?", 'Is there a better time to leave?']
const MAX_QUESTION = 300

/** An AI-written summary of the plan for the driver, and follow-up questions about it (Gemini).
 * The server answers from the plan's own numbers. Hidden when no key is set. */
export function BriefingCard({ planId }: { planId: string }) {
  const health = useQuery({ queryKey: ['health'], queryFn: getHealth, staleTime: Infinity, retry: false })
  if (!health.data?.features.briefing) return null
  return <Briefing key={planId} planId={planId} />
}

function Briefing({ planId }: { planId: string }) {
  const write = useMutation({ mutationKey: ['briefing', planId], mutationFn: () => createBriefing(planId) })
  const briefing = write.data
  const [model, setModel] = useState<string | null>(null)

  return (
    <Paper component="section" variant="outlined" aria-labelledby="briefing-heading" sx={{ p: 2 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
        <Sparkles size={16} aria-hidden />
        <Typography id="briefing-heading" variant="h3" component="h2">
          Driver briefing
        </Typography>
        {/* Say it's AI-written, once and quietly; the model name lives in the tooltip. */}
        <Tooltip title={`Written by ${briefing?.model ?? model ?? 'AI'} from this plan's numbers`}>
          <Chip label="AI" size="small" variant="outlined" sx={{ height: 18, fontSize: 10, '& .MuiChip-label': { px: 0.75 } }} />
        </Tooltip>
        <Box sx={{ flex: 1 }} />
        {!briefing && !write.isPending && (
          <Button size="small" variant="outlined" onClick={() => write.mutate()}>
            {write.isError ? 'Try again' : 'Write briefing'}
          </Button>
        )}
      </Stack>

      {write.isPending && (
        <Box aria-busy aria-label="Writing the briefing">
          <Skeleton width="95%" />
          <Skeleton width="88%" />
          <Skeleton width="60%" />
        </Box>
      )}
      {briefing && (
        <Box aria-live="polite">
          {briefing.text.split(/\n{2,}/).map((paragraph) => (
            <Typography key={paragraph} variant="body2" sx={{ '& + &': { mt: 1 } }}>
              {paragraph}
            </Typography>
          ))}
        </Box>
      )}
      {!briefing && !write.isPending && !write.isError && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
          A short note for the driver: the route to take and any hazards on it, with mile markers and times.
        </Typography>
      )}
      {write.isError && (
        <Alert severity="error" variant="outlined" sx={{ mt: 1 }}>
          {write.error.message}
        </Alert>
      )}

      <Divider sx={{ my: 1.5 }} />
      <Conversation planId={planId} onModel={setModel} />
    </Paper>
  )
}

/** Questions about this plan. The page keeps the conversation (nothing is stored) and sends
 * the recent turns with each question, so follow-ups like "and route C?" make sense. */
function Conversation({ planId, onModel }: { planId: string; onModel: (model: string) => void }) {
  const [turns, setTurns] = useState<AskTurn[]>([])
  const [draft, setDraft] = useState('')
  const ask = useMutation({
    mutationFn: (question: string) => askAboutPlan(planId, question, turns),
    onSuccess: ({ answer, model }, question) => {
      setTurns((done) => [...done, { question, answer }])
      onModel(model)
    },
  })

  const send = (question: string) => {
    const text = question.trim()
    if (!text || ask.isPending) return
    setDraft('')
    ask.mutate(text)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send(draft)
  }

  return (
    <Box>
      {turns.length > 0 && (
        <Stack component="ol" spacing={1.5} aria-label="Questions and answers" sx={{ m: 0, mb: 1.5, p: 0, listStyle: 'none' }}>
          {turns.map((turn, i) => (
            <Box component="li" key={i}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {turn.question}
              </Typography>
              <Typography variant="body2" sx={{ mt: 0.25 }}>
                {turn.answer}
              </Typography>
            </Box>
          ))}
        </Stack>
      )}
      {ask.isPending && (
        <Box aria-busy aria-label="Answering" sx={{ mb: 1.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {ask.variables}
          </Typography>
          <Skeleton width="90%" />
          <Skeleton width="55%" />
        </Box>
      )}
      {ask.isError && (
        <Alert severity="error" variant="outlined" sx={{ mb: 1.5 }}>
          {ask.error.message}
        </Alert>
      )}

      {turns.length === 0 && !ask.isPending && (
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 0.75, mb: 1.25 }}>
          {SUGGESTIONS.map((question) => (
            <Chip key={question} label={question} size="small" variant="outlined" onClick={() => send(question)} />
          ))}
        </Stack>
      )}

      <Box component="form" onSubmit={submit}>
        <OutlinedInput
          size="small"
          fullWidth
          value={draft}
          onChange={(event) => setDraft(event.target.value.slice(0, MAX_QUESTION))}
          placeholder={turns.length ? 'Ask a follow-up' : 'Ask about this trip'}
          inputProps={{ 'aria-label': 'Ask about this trip', maxLength: MAX_QUESTION }}
          endAdornment={
            <InputAdornment position="end">
              <IconButton type="submit" size="small" edge="end" aria-label="Send question" disabled={!draft.trim() || ask.isPending}>
                <ArrowUp size={16} />
              </IconButton>
            </InputAdornment>
          }
        />
      </Box>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.75 }}>
        Answers come only from this plan's routes, forecasts and departure options.
      </Typography>
    </Box>
  )
}
